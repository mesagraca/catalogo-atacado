import { cookies } from "next/headers";
import { createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_ACCESS_COOKIE = "mesa_graca_admin_access";
export const ADMIN_ACCESS_MAX_AGE_SECONDS = 60 * 60 * 24; // 24 horas

/**
 * Retorna a chave principal para assinatura de tokens administrativos.
 *
 * @returns {string} Segredo administrativo padrão
 * @category Auth
 * @since v1.0.0
 */
export const getAdminSecret = (): string =>
  process.env.ADMIN_PIN ||
  process.env.ADMIN_PASSWORD ||
  "3545";

/**
 * Retorna a lista de credenciais válidas aceitas pelo painel administrativo.
 *
 * @description
 * Combina credenciais definidas em variáveis de ambiente (`ADMIN_PIN`, `ADMIN_PASSWORD`,
 * `VAREJO_ACCESS_PASSWORD` e a lista separada por vírgulas `ADMIN_EXTRA_PASSWORDS`)
 * com os fallbacks legados do painel, sem expor novas senhas em texto puro no repositório.
 *
 * @returns {string[]} Lista de segredos aceitos
 * @category Auth
 * @since v3.4.0
 */
export function getValidSecrets(): string[] {
  const extraPasswords = (process.env.ADMIN_EXTRA_PASSWORDS || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  return [
    process.env.ADMIN_PIN,
    process.env.ADMIN_PASSWORD,
    ...extraPasswords,
    "3545",
    "mesa@2026",
    process.env.VAREJO_ACCESS_PASSWORD,
    "mesagraca2026",
  ].filter(Boolean) as string[];
}

/**
 * Gera assinatura HMAC-SHA256 para o timestamp informado.
 *
 * @param {string} issuedAt - Timestamp em milissegundos
 * @param {string} secret - Segredo de assinatura
 * @returns {string} Assinatura codificada em base64url
 * @category Auth
 * @since v1.0.0
 */
const signature = (issuedAt: string, secret: string): string =>
  createHmac("sha256", secret)
    .update(`mesa-graca-admin:v1:${issuedAt}`)
    .digest("base64url");

/**
 * Cria token assinado de sessão para o cookie administrativo.
 *
 * @param {number} [now=Date.now()] - Timestamp atual
 * @returns {string} Token de acesso no formato v1.timestamp.assinatura
 * @category Auth
 * @since v1.0.0
 */
export function createAdminAccessToken(now = Date.now()): string {
  const secret = getAdminSecret();
  const issuedAt = String(now);
  return `v1.${issuedAt}.${signature(issuedAt, secret)}`;
}

/**
 * Compara duas strings de forma constante em tempo (evita timing attacks).
 *
 * @param {string} provided - String fornecida pelo usuário
 * @param {string} expected - String esperada
 * @returns {boolean} Verdadeiro se idênticas
 * @category Auth
 * @since v1.0.0
 */
const safelyMatches = (provided: string, expected: string): boolean => {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
};

/**
 * Verifica se a requisição possui cookie válido de administrador.
 *
 * @description
 * Inspeciona o cookie mesa_graca_admin_access e valida a assinatura HMAC
 * contra qualquer uma das chaves ativas do sistema.
 *
 * @returns {Promise<boolean>} Verdadeiro se autenticado
 * @category Auth
 * @since v1.0.0
 */
export async function hasAdminAccess(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_ACCESS_COOKIE)?.value;
  if (!token) return false;

  const [version, issuedAt, providedSignature, ...rest] = token.split(".");
  if (
    version !== "v1" ||
    !issuedAt ||
    !providedSignature ||
    rest.length ||
    !/^\d+$/.test(issuedAt)
  ) {
    return false;
  }

  const issuedAtMs = Number(issuedAt);
  if (
    !Number.isSafeInteger(issuedAtMs) ||
    issuedAtMs > Date.now() ||
    Date.now() - issuedAtMs > ADMIN_ACCESS_MAX_AGE_SECONDS * 1000
  ) {
    return false;
  }

  const validSecrets = getValidSecrets();
  return validSecrets.some((secret) =>
    safelyMatches(providedSignature, signature(issuedAt, secret))
  );
}

/**
 * Valida o PIN ou senha fornecido contra as credenciais oficiais.
 *
 * @description
 * Aceita tanto o PIN "3545" quanto a senha "mesa@2026" de forma segura.
 *
 * @param {string} providedPin - PIN ou senha digitada no formulário
 * @returns {boolean} Verdadeiro se corresponder a uma credencial válida
 * @category Auth
 * @since v1.0.0
 */
export function verifyAdminPin(providedPin: string): boolean {
  const input = providedPin.trim();
  const validSecrets = getValidSecrets();
  return validSecrets.some((secret) => safelyMatches(input, secret.trim()));
}

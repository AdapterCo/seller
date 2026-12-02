export { MlApi } from "./api";
export { evaluateShipment, type Eligibility } from "./eligibility";
export { MlApiError, MlHttpClient, parseRetryAfter, type FetchLike, type MlHttpOptions } from "./http";
export { parseJsonPreservingNumbers } from "./json";
export { mapOrder, mapShipment, toMoney } from "./mappers";
export {
  buildAuthorizationUrl,
  exchangeCode,
  generatePkce,
  InvalidGrantError,
  refreshAccessToken,
  type MlOAuthConfig,
} from "./oauth";
export { DEFAULT_SYNC_CONFIG, syncAccount, type SyncConfig, type SyncDeps, type SyncOutcome } from "./sync";
export { AccountUnavailableError, ReconnectRequiredError, storeTokens, TokenService } from "./tokens";

export const ML_DEFAULTS = {
  apiUrl: "https://api.mercadolibre.com",
  authUrl: "https://auth.mercadolivre.com.br/authorization",
} as const;

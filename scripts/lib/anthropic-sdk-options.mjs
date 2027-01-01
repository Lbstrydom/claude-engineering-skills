/**
 * Constructor options for the `@anthropic-ai/sdk` client, per route.
 *
 * SDK 1.x sends `apiKey` as `Authorization: Bearer` and a client holds one
 * credential. api.anthropic.com takes either header, so the public route needs
 * nothing. A gateway may read only `X-Api-Key`, and APIM rejects a Bearer
 * token, so those two keep the headers SDK 0.x sent: the key in `X-Api-Key`,
 * set as a default header. `Authorization: null` removes the Bearer copy.
 *
 * The same options construct correctly on a consumer's older 0.x SDK.
 *
 * @module scripts/lib/anthropic-sdk-options
 */

/**
 * @param {object} route
 * @param {string} route.baseURL `''` for api.anthropic.com
 * @param {string} route.azureKey set only for an Azure / Foundry endpoint
 * @param {string} route.apiKey the resolved key
 * @param {string} route.authMode `api-key` (APIM) or `bearer` (Foundry)
 * @returns {Promise<object>}
 */
export async function sdkClientOptions({ baseURL, azureKey, apiKey, authMode }) {
  if (baseURL && azureKey) {
    // Both Azure Claude transports serve the NATIVE Anthropic API at
    // `${baseURL}/v1/messages`; they differ ONLY in which header carries the
    // credential. maxRetries: the SDK honours Retry-After on 429 (Azure's
    // small quotas).
    const { azureMaxRetries } = await import('./azure-throttle.mjs');
    const common = { baseURL, maxRetries: azureMaxRetries() };
    if (authMode === 'api-key') {
      // APIM subscription key. The SDK has no `api-key` option, so it is a
      // default header; `apiKey` is still needed for the SDK to construct.
      // Bearer is rejected with "Access denied due to missing subscription
      // key" (measured 2026-08-13 against a live APIM front-end).
      return { ...common, apiKey: azureKey, defaultHeaders: { 'api-key': azureKey, 'X-Api-Key': azureKey, Authorization: null } };
    }
    // Direct AI Foundry inference endpoint: `Authorization: Bearer <key>`.
    // `apiKey: null` stops a 0.x SDK adding ANTHROPIC_API_KEY from the env.
    return { ...common, authToken: azureKey, apiKey: null };
  }
  if (baseURL) {
    // A gateway may want its own token as well as the key for the API behind it.
    const token = process.env.ANTHROPIC_AUTH_TOKEN?.trim();
    return token
      ? { baseURL, authToken: token, apiKey: null, defaultHeaders: { 'X-Api-Key': apiKey } }
      : { baseURL, apiKey, defaultHeaders: { 'X-Api-Key': apiKey, Authorization: null } };
  }
  return { apiKey };
}

// OAuth client metadata for the test operator. No incoming login or token
// endpoint on the bot. Only the operator's loopback client receives the code.
export const samokatPath = '/family-samokat-client.json';
export const samokatScope = 'mcp.samokat.showcase:view';
export const samokatMetadata = Object.freeze({
  client_id: 'https://recipeboibot-test.89-223-123-75.sslip.io'+samokatPath,
  client_name: 'Твои рецепты — цены тестового каталога',
  client_uri: 'https://dishfinder.ru/',
  application_type: 'native',
  redirect_uris: ['http://127.0.0.1:39147/samokat/return'],
  grant_types: ['authorization_code','refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
  scope: samokatScope
});

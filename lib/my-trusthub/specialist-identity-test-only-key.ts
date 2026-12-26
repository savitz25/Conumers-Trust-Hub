/**
 * TEST ONLY. This is a local Ed25519 fixture, not a production signing key.
 * Do not copy it into an environment variable, a .env file, Vercel project
 * settings, or any production deployment artifact.
 * Production issuance goes through verifiedParent and has no key in this repository.
 * Production routes must not import this module.
 */
export const SYNTHETIC_TEST_PRIVATE_PKCS8 = "MC4CAQAwBQYDK2VwBCIEIKKgizt8imbOhjFXt9rg7IAvTYnhH++cGoaUt3pe6kng";
export const SYNTHETIC_TEST_PUBLIC_SPKI = "MCowBQYDK2VwAyEAgYvu85jq2iujgcFS74cJMfK3WQlmY4GTrD5YYJXNiQI=";

/**
 * Canonical feature-side import path for the Radient Cloud `RelayEndpoints`
 * adapter (RFC §7.3 L430 places `cloud-endpoints.ts` under `cloud-session/`).
 * The implementation lives beside `cloud-client.ts` in `@/connection` so the
 * transport and its `RelayEndpoints` mapping share types and error mapping.
 */
export { createCloudEndpoints } from "@/connection/cloud-endpoints";

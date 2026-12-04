export interface SignatureInput {
  secret: string;
  /** Unix seconds, as sent in X-Vortex-Timestamp. */
  timestamp: number;
  callId: string;
  client: string;
  subject: string;
  toolKey: string;
  /** The exact request body bytes. */
  body: Buffer;
}

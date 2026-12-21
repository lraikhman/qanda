/** The TLS key exchange the visitor's browser negotiated with Cloudflare. X25519MLKEM768 is the hybrid post-quantum one. */
export function tlsGroup(req: Request): string {
  const cf = (req as unknown as { cf?: { tlsClientKeyExchangeGroup?: string } }).cf;
  return cf?.tlsClientKeyExchangeGroup || 'unknown';
}
export function tlsVersion(req: Request): string {
  const cf = (req as unknown as { cf?: { tlsVersion?: string } }).cf;
  return cf?.tlsVersion || 'unknown';
}

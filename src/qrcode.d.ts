// Only the pure-JS core of the `qrcode` package is used (it needs no canvas or file system), to draw the authenticator QR.
declare module 'qrcode/lib/core/qrcode.js' {
  const QR: { create(text: string, opts?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }): { modules: { size: number; data: Uint8Array } } };
  export default QR;
}

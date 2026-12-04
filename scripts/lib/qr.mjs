// The QR code maker lives with the server (server/qr.js: the LAN sign-in's QR code in OPTIONS → DATA uses it too);
// the scripts (npm run tailnet, the tests) take the same functions from here.
//   const q = makeQR('https://example.com/', 'M');   // { size, dark(x, y) }
//   console.log(qrToTerminal(q));                    // two module rows per text line, black on white
export { makeQR, qrToTerminal, qrToImage, qrToSvg } from '../../server/qr.js';

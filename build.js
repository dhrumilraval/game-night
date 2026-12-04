// Builds one self-contained index.html (libraries inlined; only the PeerJS handshake server is online).
const fs = require('fs');
const read = (p) => fs.readFileSync(p, 'utf8');
const safe = (js) => js.replace(/<\/script/gi, '<\\/script').replace(/\/\/# sourceMappingURL=.*$/gm, '');
function build(extraHead = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#121015">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Game Night</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&display=swap" media="print" onload="this.media='all'">
<style>
${read('src/style.css')}
</style>
${extraHead}
</head>
<body>
<main id="app"></main>
<div id="toast" role="status" aria-live="polite"></div>
<script>/* PeerJS 1.5.5 (MIT) */
${safe(read('node_modules/peerjs/dist/peerjs.min.js'))}
</script>
<script>/* qrcode-generator 2.0.4 (MIT) — Kazuhiko Arase */
${safe(read('node_modules/qrcode-generator/dist/qrcode.js'))}
</script>
<script>
${safe(read('src/engine.js'))}
</script>
<script>
${safe(read('src/cards.js'))}
</script>
<script>
${safe(read('src/liars.js'))}
</script>
<script>
${safe(read('src/app.js'))}
</script>
</body>
</html>
`;
}
fs.writeFileSync('index.html', build()); // served by GitHub Pages and by server.js
fs.mkdirSync('test/site', { recursive: true });
fs.writeFileSync('test/site/index.html', build(`<script>window.LPG_PEER_OPTS={host:location.hostname,port:9000,path:'/peer',secure:false,debug:1,config:{iceServers:[]}};</script>`));
console.log('built index.html', fs.statSync('index.html').size, 'bytes');

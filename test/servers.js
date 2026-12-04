const { ExpressPeerServer } = require('peer');
const express = require('express'); const path = require('path');
const sig = express(); const server = sig.listen(9000, '127.0.0.1');
sig.use('/peer', ExpressPeerServer(server, { path: '/' }));
const site = express(); site.get('/', (q, r) => r.sendFile(path.join(__dirname, 'site', 'index.html')));
site.listen(8080, '127.0.0.1', () => console.log('servers up'));

'use strict';
const fs=require('node:fs'),path=require('node:path');
fs.copyFileSync(require.resolve('html5-qrcode/html5-qrcode.min.js'),path.join(__dirname,'../public/scanner.js'));
console.log('SIAP V2 static assets ready');

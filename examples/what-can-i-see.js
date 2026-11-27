// What a program sees from inside the sandbox. Run it next to your own shell
// to compare: node examples/what-can-i-see.js, then
// codecage run examples/what-can-i-see.js
const fs = require('node:fs');
const os = require('node:os');

const keys = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/i.test(k));
console.log('secret looking env vars:', keys.length ? keys.join(', ') : 'none');
console.log('home:', os.homedir());
console.log('ssh folder visible:', fs.existsSync(`${os.homedir()}/.ssh`));
console.log('network interfaces:', Object.keys(os.networkInterfaces()).join(', ') || 'none');
fetch('https://example.com')
  .then(() => console.log('internet: reachable'))
  .catch((err) => console.log('internet: blocked,', err.cause?.code ?? err.message));

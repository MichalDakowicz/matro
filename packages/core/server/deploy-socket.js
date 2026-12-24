const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

// Tells scripts/deploy.sh whether a restart would interrupt somebody. A socket in the data folder and no address, because an address
// could be asked from outside through a proxy. Only where deploy.sh has made its folder, so other setups never have it.
function answerDeploys(dataDir, inUse) {
  const file = path.join(dataDir, 'deploy', 'in-use.sock');
  if (!fs.existsSync(path.dirname(file))) return null;
  const server = http.createServer((_req, res) => res.end(inUse() ? 'in use' : 'free'));
  // Without an answer a deploy goes on as before, so this must not keep Matro from starting.
  const failed = error => console.error(`Deploys cannot ask who is watching: ${error.message}`);
  server.on('error', failed);
  try {
    fs.rmSync(file, { force: true }); // left by a Matro that was killed
    server.listen(file).unref();
  } catch (error) { failed(error); }
  return server;
}
module.exports = { answerDeploys };

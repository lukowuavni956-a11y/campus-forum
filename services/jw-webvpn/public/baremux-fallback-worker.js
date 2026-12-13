'use strict';

const pendingPorts = [];

self.addEventListener('message', (event) => {
  if (event.data && event.data.__jwConnectPort && event.ports && event.ports[0]) {
    const port = event.ports[0];
    if (typeof self.onconnect === 'function') {
      self.onconnect({ ports: [port] });
    } else {
      pendingPorts.push(port);
    }
  }
});

importScripts('/baremux/worker.js');

if (typeof self.onconnect === 'function') {
  while (pendingPorts.length > 0) {
    self.onconnect({ ports: [pendingPorts.shift()] });
  }
}

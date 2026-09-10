// server/discovery.js
// =
// Lightweight LAN discovery over UDP. The clinic server broadcasts a small
// JSON beacon to the local network a few times per second; client machines
// listen for a short window during the pairing flow and list what they find.
//
// Broadcast is used (rather than mDNS/UDP-unicast) because it needs no name
// server, no internet, and works across the typical single-subnet clinic LAN.
// The beacon carries no credentials — the pairing code is entered separately
// on the server screen, so merely seeing a beacon grants nothing.

import dgram from 'node:dgram';
import os from 'node:os';

export const DISCOVERY_PORT = 41234;
const BEACON_INTERVAL_MS = 2000;
const BEACON_TTL_MS = 4000;

// All legacy IPv4 broadcast-capable destinations on this host: the directed
// broadcast for each interface plus the global broadcast address. Sending to
// every interface broadcast covers multi-NIC machines.
function broadcastTargets() {
  const targets = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      const parts = (iface.address || '').split('.').map(Number);
      const mask = (iface.netmask || '255.255.255.0').split('.').map(Number);
      const broadcast = parts
        .map((p, i) => (p & mask[i]) | (~mask[i] & 0xff))
        .join('.');
      targets.add(broadcast);
    }
  }
  return [...targets];
}

function localIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

export function readabilityForServer(list) {
  return list.map((s) => `${s.name} (${s.address}:${s.port})`);
}

export function startDiscoveryBeacon({ name, id, port }) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let closed = false;
  // `port` is the API (HTTP) port clients should connect to; the beacon itself
  // lives on DISCOVERY_PORT at the transport level, unrelated to `port`.
  const servicePort = port || 4100;

  const send = () => {
    if (closed) return;
    const payload = Buffer.from(
      JSON.stringify({ service: 'sana-clinic', name, id, port: servicePort })
    );
    for (const target of broadcastTargets()) {
      socket.send(payload, DISCOVERY_PORT, target, () => {});
    }
  };

  // A probing client answers faster this way: it also replies unicast to the
  // requester, so a client that just missed a broadcast still gets an
  // immediate response (and the scan never waits out the beacon interval).
  const replyTo = (rinfo) => {
    if (closed) return;
    const payload = Buffer.from(
      JSON.stringify({ service: 'sana-clinic', name, id, port: servicePort })
    );
    socket.send(payload, rinfo.port, rinfo.address, () => {});
  };

  socket.on('message', (msg, rinfo) => {
    try {
      if (JSON.parse(msg.toString()).service === 'sana-probe') replyTo(rinfo);
    } catch {
      /* ignore malformed packets */
    }
  });

  socket.on('error', (err) => {
    if (!closed) console.warn('[discovery] beacon socket error:', err?.message);
  });

  socket.bind(DISCOVERY_PORT, () => send());

  const interval = setInterval(send, BEACON_INTERVAL_MS);
  interval.unref?.();

  return {
    // Lets main.js update the clinic name once it's known after first login.
    setName(next) {
      name = next;
    },
    close() {
      closed = true;
      clearInterval(interval);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    },
  };
}

/**
 * Listen for beacons for `timeoutMs`, returning the unique servers found.
 * Also sends a probe packet so a server can respond immediately even if its
 * beacon just fired.
 */
export function scanForServers(timeoutMs = BEACON_TTL_MS) {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = (result) => {
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      resolve(result);
    };

    socket.on('message', (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString());
        if (data.service !== 'sana-clinic') return;
        const key = `${data.id}|${rinfo.address}`;
        if (!found.has(key)) {
          found.set(key, {
            id: data.id,
            name: data.name || 'Sana Clinic',
            address: rinfo.address,
            // The beacon advertises the API port clients should reach; the
            // packet's source port is the UDP discovery socket itself.
            port: data.port || rinfo.port,
          });
        }
      } catch {
        /* ignore malformed packets */
      }
    });
    socket.on('error', () => done([]));
    socket.bind(DISCOVERY_PORT, () => {
      // Probe to nudge any servers into answering immediately.
      const probe = Buffer.from(JSON.stringify({ service: 'sana-probe' }));
      for (const target of broadcastTargets()) {
        socket.send(probe, DISCOVERY_PORT, target, () => {});
      }
    });

    setTimeout(() => done([...found.values()]), timeoutMs);
  });
}

export { localIPv4 };
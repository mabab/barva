// A post box for introductions. Two browsers cannot find each other on their own, so they
// swap connection details through public MQTT brokers. Only those details pass through
// them, sealed with a key made from the room code; cards and moves never do.

const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const KEEP_ALIVE = 30;
const RETRY = 3000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const text = (s) => {
  const bytes = encoder.encode(s);
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
};

/** An MQTT 3.1.1 packet: type byte, remaining length, body. */
function packet(type, body) {
  const length = [];
  let rest = body.length;
  do {
    length.push((rest % 128) | (rest >= 128 ? 128 : 0));
    rest = Math.floor(rest / 128);
  } while (rest > 0);
  return new Uint8Array([type, ...length, ...body]);
}

/** One broker connection that keeps itself alive until closed. */
function broker(url, topic, { onReady, onMessage }) {
  let socket = null;
  let ready = false;
  let closed = false;
  let ping = null;
  let pending = new Uint8Array(0);

  const connect = () => {
    socket = new WebSocket(url, 'mqtt');
    socket.binaryType = 'arraybuffer';
    pending = new Uint8Array(0);
    socket.onopen = () => {
      const id = `barva-${crypto.randomUUID().slice(0, 12)}`;
      socket.send(packet(0x10, [...text('MQTT'), 4, 2, 0, KEEP_ALIVE, ...text(id)]));
    };
    socket.onmessage = ({ data }) => read(new Uint8Array(data));
    socket.onclose = () => {
      ready = false;
      clearInterval(ping);
      if (!closed) setTimeout(() => !closed && connect(), RETRY);
    };
  };

  const read = (chunk) => {
    const joined = new Uint8Array(pending.length + chunk.length);
    joined.set(pending);
    joined.set(chunk, pending.length);
    pending = joined;
    for (;;) {
      let length = 0;
      let at = 1;
      let scale = 1;
      for (;;) {
        if (at >= pending.length) return;
        const byte = pending[at++];
        length += (byte & 127) * scale;
        if (byte < 128) break;
        scale *= 128;
        if (at > 4) return socket.close();
      }
      if (pending.length < at + length) return;
      handle(pending[0] >> 4, pending.subarray(at, at + length));
      pending = pending.slice(at + length);
    }
  };

  const handle = (type, body) => {
    if (type === 2 && body[1] === 0) {
      socket.send(packet(0x82, [0, 1, ...text(topic), 0]));
      ping = setInterval(() => socket.send(packet(0xc0, [])), (KEEP_ALIVE - 5) * 1000);
    } else if (type === 9) {
      ready = true;
      onReady();
    } else if (type === 3) {
      const skip = 2 + (body[0] << 8) + body[1];
      onMessage(body.slice(skip));
    }
  };

  connect();
  return {
    publish(to, bytes) {
      if (ready) socket.send(packet(0x30, [...text(to), ...bytes]));
    },
    close() {
      closed = true;
      clearInterval(ping);
      socket?.close();
    },
  };
}

/** Listens on `topic` at every broker; resolves once at least one of them does. */
export function openBox(topic, onMessage, timeout = 8000) {
  return new Promise((resolve, reject) => {
    let links = [];
    const box = {
      send: (to, bytes) => links.forEach((link) => link.publish(to, bytes)),
      close: () => links.forEach((link) => link.close()),
    };
    const timer = setTimeout(() => {
      box.close();
      reject(new Error('no signal'));
    }, timeout);
    const onReady = () => {
      clearTimeout(timer);
      resolve(box);
    };
    links = BROKERS.map((url) => broker(url, topic, { onReady, onMessage }));
  });
}

/** The topic and the sealing key that everybody who knows the room code can work out. */
export async function roomSecrets(code) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode('barva-room-1'), iterations: 200000 }, base, 384),
  );
  const key = await crypto.subtle.importKey('raw', bits.slice(16), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = `barva/1/${[...bits.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  return {
    topic,
    async seal(value) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(value))));
      return new Uint8Array([...iv, ...body]);
    },
    async open(bytes) {
      try {
        const body = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
        return JSON.parse(decoder.decode(body));
      } catch {
        return null;
      }
    },
  };
}

// The low level: TCP, then TLS, then HTTP/2 frame by frame, with the flow control in the program's hands.
// The operations are the vtable's (there is no wrapper for them); `origine:@std/h2` only makes the session
// something to `for await` over. TCP and TLS come from std.
import type { Api, Fields, H2Settings } from '../types/api.d.ts';
import { Scheme, TlsVersion } from 'origine:@std/abi';
import { Alpn, H2Error, H2FrameType, H2Setting, Method, Port } from 'origine:@std/iana';
import { H2Session } from 'origine:@std/h2';
import { Loop } from 'origine:@std/loop';
import { type IpAddr, SocketAddr, TcpStream } from 'origine:@std/net';
import { TlsConnector } from 'origine:@std/tls';

const WINDOW = 1 << 20;
const NO_PADDING = 0;
const NEW_STREAM = 0;
const NOTHING = 0;
const BATCH = 4096;
const HANDSHAKE_TIMEOUT = 5000;

const SETTINGS: H2Settings = {
  [H2Setting.HEADER_TABLE_SIZE]: 4096,
  [H2Setting.ENABLE_PUSH]: 0,
  [H2Setting.MAX_CONCURRENT_STREAMS]: 100,
  [H2Setting.INITIAL_WINDOW_SIZE]: 65535,
  [H2Setting.MAX_FRAME_SIZE]: 16384,
  [H2Setting.MAX_HEADER_LIST_SIZE]: 65536,
  [H2Setting.ENABLE_CONNECT_PROTOCOL]: 0,
  [H2Setting.NO_RFC7540_PRIORITIES]: 1,
};

export async function get(api: Api, loop: Loop, ip: IpAddr, host: string): Promise<number> {
  const tcp = await TcpStream.connect(loop, SocketAddr.new(ip, Port.Https), { nodelay: true });
  const connector = TlsConnector.create(api, { roots: api.net.tls.bundledRoots(), alpn: [Alpn.H2], versions: [TlsVersion.V13] });
  const tls = await connector.connect(tcp, host, { timeout: HANDSHAKE_TIMEOUT }); // consumes `tcp`
  if (tls.info.alpn !== Alpn.H2) {
    await tls[Symbol.asyncDispose]();
    return NOTHING;
  }

  const { h2 } = api.net;
  await using session = H2Session.client(tls, { settings: SETTINGS, window: WINDOW, batch: BATCH, extensions: [], validate: true }); // consumes `tls`
  {
    const request: Fields = [[':method', Method.Get], [':scheme', Scheme.Https], [':authority', host], [':path', '/']];
    const id = h2.headers(session.handle, NEW_STREAM, request, { endStream: true, padding: NO_PADDING });
    let received = 0;
    for await (const frame of session.frames()) { // takes the read side; leaving the loop gives it back
      switch (frame.type) {
        case H2FrameType.PING:
          if (!frame.ack) h2.ping(session.handle, frame.opaque, true); // PINGs are not answered for you; SETTINGS are (RFC 9113)
          break;
        case H2FrameType.DATA: {
          using data = frame.data; // the frame's bytes are ours: disposed at the end of this block
          received += data.length;
          h2.consume(session.handle, frame.streamId, data.length); // the window is given back by hand
          if (frame.endStream && frame.streamId === id) {
            h2.goaway(session.handle, id, H2Error.NO_ERROR, new Uint8Array());
            return received;
          }
          break;
        }
        case H2FrameType.RST_STREAM:
          return received;
      }
    }
    return received;
  }
}

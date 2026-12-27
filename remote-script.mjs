// Finds Curve's control surface in Live and passes requests on to it. Its code is in remote-script/Curve.
const PORTS = Array.from({ length: 9 }, (_, i) => 3370 + i);
const PING_TIMEOUT_MS = 3000;

/**
 * @param {{url?:string, ports?:number[]}} [options] `url`: always ask here, for the simulator and the tests
 * @returns {{ask:(tool:string, args:object, timeoutMs:number) => Promise<{status:number, body:any}>}}
 *   `ask` throws an error with `errorCode` when there is no usable answer
 */
export function createScriptClient({ url, ports = PORTS } = {}) {
  let known = url ?? null;

  /** Two copies of Live can be open. The one that was used before stays the one, as long as it answers. */
  async function find() {
    if (known) return known;
    const answers = await Promise.all(ports.map(isScript));
    const port = ports.find((_, i) => answers[i]);
    known = port === undefined ? null : `http://127.0.0.1:${port}`;
    return known;
  }

  async function ask(tool, args, timeoutMs) {
    const base = await find();
    if (!base) throw problem('offline', 'Curve\'s control surface does not answer.');
    let reply;
    try {
      reply = await fetch(`${base}/api/tools/${tool}?timeoutMs=${timeoutMs}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args), redirect: 'error',
        // The script answers at its own time limit. This is only for when it does not.
        signal: AbortSignal.timeout(timeoutMs + 5000),
      });
      return { status: reply.status, body: await reply.json() };
    } catch (error) {
      if (error?.name === 'TimeoutError') throw problem('timeout', 'Live did not answer in time.');
      if (reply) throw problem('server', 'Live gave an answer that Curve could not read.');
      known = url ?? null;
      if (error?.cause?.code === 'ECONNREFUSED') throw problem('offline', 'Curve\'s control surface does not answer.');
      // The request may have reached Live before the connection broke.
      throw problem('connection', 'The connection to Live broke.');
    }
  }

  return { ask };
}

const problem = (errorCode, message) => Object.assign(new Error(message), { errorCode });

async function isScript(port) {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/ping`, { redirect: 'error', signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    return reply.ok && (await reply.json()).curve === true;
  } catch {
    return false; // nothing there, or another program
  }
}

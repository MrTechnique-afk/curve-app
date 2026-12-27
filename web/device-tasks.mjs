/** Listens for the buttons on the Curve device in Live, and does what they ask in this page. */

const ask = (address, body) => fetch(`/device/${address}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

/**
 * @param {{run:(order:{action:string, target?:object}) => Promise<{ok:boolean, text:string}>, flush:() => Promise<any>, onSaved:(revision:string) => void, onAdding:(on:boolean) => void, onPreview:(state:{on:boolean, text:string}) => void}} options
 *   `flush` saves what `run` changed, because the device reads the length and Auto from the file after the answer;
 *   `onAdding`: Add Knobs on the device is on or off;
 *   `onPreview`: Preview went on or off, or has something else to say;
 *   `onSaved`: the server's file may hold other lanes than this page
 */
export function listenToDevice({ run, flush, onSaved, onAdding, onPreview }) {
  if (typeof EventSource === 'undefined') return;
  // The browser connects again by itself when Curve was restarted.
  const events = new EventSource('/device/events');
  events.addEventListener('saved', (event) => onSaved(JSON.parse(event.data).revision));
  events.addEventListener('adding', (event) => onAdding(JSON.parse(event.data).on));
  events.addEventListener('preview', (event) => onPreview(JSON.parse(event.data)));
  // Without Curve nobody adds knobs or moves them. It says so again when it is back.
  events.addEventListener('error', () => { onAdding(false); onPreview({ on: false, text: '' }); });
  events.addEventListener('task', async (event) => {
    const { id, ...order } = JSON.parse(event.data);
    try {
      // The server does the task itself when this page was too slow, for example because its window is closed.
      if (!(await ask('take', { id })).ok) return;
      const answer = await run(order)
        .catch((error) => ({ ok: false, text: error?.message || 'Something went wrong. Try again.' }));
      await flush();
      await ask('done', { id, ...answer });
    } catch { /* The server is gone, and the device notices that. */ }
  });
}

/** Turns Add Knobs on the device off. */
export const stopAdding = () => ask('stop', {});

/** Changes that the device's buttons made while no page was open, oldest first. */
export async function stepsWithoutPage(revision) {
  if (!revision) return [];
  try {
    const response = await fetch(`/device/steps?revision=${encodeURIComponent(revision)}`);
    return response.ok ? (await response.json()).steps : [];
  } catch {
    return [];
  }
}

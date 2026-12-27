# Checks of the control surface, without Live

These checks run Curve's own control surface (`remote-script/Curve`) in Python, around a stand-in for Live, and compare what arrives with what Curve drew. One of them also runs Producer Pal's real code, from which parts of the control surface are adapted, and compares the two.

## Run

    node --test test-real/lanes.check.mjs
    node --test test-real/undo.check.mjs
    node --test test-real/reading.check.mjs
    node --test test-real/restart.check.mjs
    node --test test-real/producer-pal.check.mjs

Each has ports of its own, so they can run at the same time.

`node --test` without a file does not run them, because it does not look for the name `*.check.mjs`. `ROUNDS=30` before the first or the last command makes it try more random sessions. The first one gets slower with every round, so it is better run a few times at once with `SEED=1`, `SEED=2` and so on, which give other sessions.

They need Python 3. Only the last one needs a copy of Producer Pal 2.6.1 in `~/ref/producer-pal`, or in the folder named by `PRODUCER_PAL_REPO`, with `npm install` and `npm run parser:build` done there. Without it, that check is skipped and the reason is printed. The copy is only read. What is built from it goes to a temporary folder.

## What is real

- Curve: engine, plan, link, `server.mjs` and the control surface.
- In the last check, Producer Pal: its REST server, its Max JavaScript (`live-api-adapter.js`), and its Python control surface (`Producer_Pal`), built with its own build settings.

## What is a stand-in

- Live: `live-model.mjs` holds the Set, the clips, the automation and the undo history, and `fake_live.py` gives it to the Python code as Live's API. It follows what Producer Pal's documents say was measured in Live 12.4.6. If those documents are wrong or Live changes, these checks do not notice.
- Max, for Producer Pal: `real.mjs` passes the messages between the parts, and cuts long texts as Max does.

A request that the stand-in does not know makes a check fail, and so does copying a clip in the way that closes the real Live.

## What is compared

Each point (time, raw value, jump, curve), and the line at 1500 times per lane. Times may differ by 0.0001 beat, because Curve writes them with four decimals. Readings within 0.0005 beat of a jump are left out. In the arrangement, two clips that touch may leave a slit of less than 0.000003 beat with the old value, and that is accepted too.

In the last check, the clips and their content, the automation, the slots and the scenes of both Sets must be the same after every request, and after every step of undo.

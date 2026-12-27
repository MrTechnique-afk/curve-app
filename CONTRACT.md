# Curve: shared design

Curve writes and randomises automation on tracks, devices and plug-ins in Ableton Live 12.4+. It makes no
sound and has no effects. It works out points, and its own control surface in Live
(`remote-script/Curve`, Python) puts them into Live. Parts of it are adapted from Producer Pal (MIT, https://github.com/adamjmurray/producer-pal; a clone of 2.6.1 is at ~/ref/producer-pal; READ ONLY, never edit it).
The owner is a music producer, not a programmer. All words on screen and in errors are plain English: say
what happened and what to do. No metaphors or marketing phrasing anywhere, including comments and docs.

Rules for all code: plain JavaScript ES modules (`.mjs`), no runtime dependencies, no build step needed to run, JSDoc types,
small functions, comments only where the reason is not obvious. `engine/`, `live/` and `sim/sim-live.mjs` must run in
both Node 18+ and a browser (no `node:` imports, no DOM). Tests: `node --test`, in `test/<your-area>.test.mjs`.
Only edit files you own. Do not git commit. If this contract is wrong or ambiguous, choose the sensible reading and say so in your final report.

## Units
- Time `t`: Live beats = quarter notes, from the start of the lane. Float. Meter only matters for bar|beat text.
- Value `v`: 0..1 across the parameter's full range. raw = min + v * (max - min). Stepped parameters round raw to an integer.

## Points
```
/** @typedef {{t:number, v:number, join:'line'|'hold'|'bend', bend?:number}} Point */
```
`join` says how the line ARRIVES at this point from the previous one (same as Producer Pal's notation):
- `line` straight ramp; `hold` keep the previous value until t, then jump; `bend` curved ramp, `bend` -1..1 (nonzero),
  positive = above the straight line, negative = below, whichever way the ramp goes.
- First point: `join:'line'`, at t=0. Last point: at t=lengthBeats. Sorted by t. v always within 0..1.
- Two points may share a time only as "ramp to here, then jump": the second has `join:'hold'`. Never three.
- Max 1000 points in a lane. Aim for few: a person must be able to edit the result by hand. 16 bars of slow movement should be roughly 10-60 points.
- A bend is Live's own curve: a cubic Bezier in a unit box from (0,0) to (1,1); x = fraction of the segment's time, y = fraction of the
  value change; control points from ~/ref/producer-pal/src/notation/barbeat/envelope/envelope-curves.ts (`curveToCoefficients`).
  Amounts are written to Live with 2 decimals. A single bend cannot be S-shaped; S needs two bends meeting at the inflection.
- Stepped parameters (quantized) only ever use `hold`.

## Target (a parameter in Live)
```
{ key:'t0/d1/p5' | 't0/volume' | 't0/pan' | 't0/send0' | 't0/d0/c1/volume',   // address, for display and matching
  trackPath:'t0', trackName:'Bass', devicePath:'t0/d1'|null, deviceName:string|null,
  paramName:'Filter Freq', paramIndex:5|null,
  writeTarget:'472'|'volume',        // what goes before the colon in a line of `envelopes`; ids change every Live session
  min:0, max:1, quantized:false, valueItems:string[]|null, value:0.42 /* current, raw */ }
```

## Recipe (how a lane is generated)
```
{ method:'drift'|'arcs'|'steps'|'wander'|'pulses'|'shape'|'motif'|'breathe'|'wobble'|'gate'|'kicks'|'throws'|'build'|'roll'|'together'|'glideloop'|'steploop'|'waves'|'drawn',
  seed:int 0..999999,
  lo:0..1, hi:0..1,        // range; lo<=hi. Output never leaves it (except inside locked bars)
  density:0..1,            // how much happens
  smooth:0..1,             // 0 = steps/corners, 1 = fully smooth
  grid:beats (4,2,1,.5,.25,  or triplets 4/3,2/3,1/3,1/6),  // changes land on this
  swing:0..1,              // delays every second grid step by up to a third of a step (1 = triplet feel)
  chance:0..1,             // probability that a grid step changes (steps, pulses)
  bias:-1..1,              // leans values to low or high end
  repeatBeats:0|n,         // 0 = no repeat, else the first n beats loop
  weights:number[]|null,   // for stepped parameters: one per value
  shape:'sine'|'triangle'|'ramp-up'|'ramp-down'|'swell'|'duck'|'s-curve'|'square'|'plateau'|'rise-cut'|'stairs'|'bounce'|'settle', cycles:number, phase:0..1, bendAmount:-1..1,
  movement:int 0..999999,  // together, glideloop, waves: lanes with the same number belong together
  part:int,                // waves: the lane's place among all lanes, which chooses one of four waves
  repeats:0..1,            // glideloop, steploop: 0 = always new, 1 = the same loop every time
  jitter:0..1 }            // shape: random change per cycle; motif, wobble, gate, kicks: how much repeats and hits differ; together: how much is the lane's own pattern
```
`defaultRecipe(overrides)` fills every field. Same recipe + same length/meter = same points, always, on every machine.

## Lane and session
```
Lane { id, target, recipe, points:Point[], on:true, locked:false /* reroll leaves whole lane alone */,
       lockedRanges:[{start,end}] /* beats; reroll leaves those alone */, tolerance:0.01,
       follow?:{laneId, opposite:boolean, amount:0..1} /* only on a lane that follows another */ }
Session { version:1, name, lengthBeats, meter:{num,den}, tempo, lanes:Lane[],
          destination:{kind:'session', scene:0} | {kind:'arrangement', startBeat:0} }
```
All state updates return new objects; never mutate inputs.

## Module APIs
### engine/random.mjs, engine/pattern.mjs, engine/phrases.mjs, engine/generators.mjs  (owner A)
- `rng(seed) -> {next():0..1, int(min,max), pick(arr), weighted(weights)->index, fork(label)->rng}`; uses vendored pure-rand. Noise via vendored simplex-noise.
- `METHODS: [{id,label,description,controls:string[] /* recipe fields that affect it */}]`, `SHAPES:[{id,label}]`, `GRIDS:[{beats,label}]`
- `generators.mjs` has the lists, the first six methods and the step from one repeat to a whole lane. `phrases.mjs` has the methods that follow bars and phrases. `pattern.mjs` has their shared helpers.
- `looping.mjs` has “Glide loop”, “Step loop” and “Waves”, on code ported from synthesizer modules (`marbles.mjs`, `turing.mjs`, `poly-lfo.mjs`, see LICENSES.md). The loop is 8 to 16 grid steps: a bar, or half or double that and so on. A changed value takes the place of the old one, so the loop stays in time with the bar; the original Marbles restarts its loop there (`inTime: false`).
- `together.mjs` has the method where lanes move together: `sharedMovement(movement, {length, meter}) -> Point[]` times a pattern from another method, chosen by the lane's own seed. `rerollAll`, the page's Generate and Reroll for all lanes, and the device give
  every lane the same new `movement` (`movementFor(masterSeed)` in session.mjs). `reroll` of one lane keeps the one it has. The lanes only stay in step when they have the same length and repeat.
- A method with `fillsLength:true` covers the lane once (`shape`, `build`, `roll`): making the lane longer generates it again instead of adding more after it.
- `defaultRecipe(overrides)`
- `generate(recipe, {lengthBeats, meter, quantized=false, valueCount=0, tolerance=0.01}) -> Point[]`. Curved methods must output real `bend` points:
  `arcs`, `shape` make bends directly where possible; `drift`, `wander` sample a smooth function and call `fitBends`. `drawn` returns null (points come from the user).
- Vendored libraries go in vendor/ with their licence text. Sources are installed at ~/vend/node_modules. Make them single self-contained ESM files that load in a browser without a bundler.
### engine/curve.mjs, engine/fit.mjs, engine/notation.mjs  (owner B)
- `bendCoefficients(bend, rising)`, `valueAt(points,t)` (at a jump returns the value after it; `valueBefore(points,t)` returns the one before), `sample(points,n)`,
  `toPath(points,{width,height,lengthBeats}) -> SVG path string` with real `C` commands for bends (y: v=1 at top)
- `fitBends(f, {start,end,tolerance=0.01,breaks:number[]=[],maxPoints=1000}) -> Point[]`: f is a function t->v. Fewest `line`/`bend` points staying within tolerance
  everywhere (measured with the 2-decimal bend). Points on `breaks`. Falls back to more points, never to more error.
- `slice(points,start,end) -> Point[]` re-based to t=0, exact at both edges; segments cut through a bend are refitted (tolerance 0.002)
- `splice(base, patch, start, end)`: base outside, patch (already in base time) inside; no value change outside
- `simplify(points,{tolerance})`, `validate(points,lengthBeats) -> string[]` problems
- `toNotation(points, target, meter) -> string` (`1|1 0.2 / 2|1 0.8 ~0.7 3|1 0.3`), raw values, times precise to <0.0005 beat, `parseNotation(text, target, meter)`
  (parse what ppal-read-clip returns too, including "(display)" text), `beatsToBarBeat(beats, meter)`, `barBeatToBeats(text, meter)`
### engine/lanes.mjs, engine/session.mjs, engine/history.mjs, engine/presets.mjs  (owner C)
- lanes: `makeLane(target, session, recipeOverrides)`, `regenerate(lane, session)`, `reroll(lane, session, seed)` (respects lockedRanges; an explicit point at each lock edge; locked content unchanged),
  `vary(lane, session, {amount, seed})` (keeps the outline, changes details; respects range, locks, stepped), `setPoints(lane, points)` (hand drawn/bent -> method 'drawn' if points replaced),
  `movePoint`, `addPoint`, `removePoint`, `bendSegment(points,index,bend)`, `invert`, `reverse`, `scaleToRange`, `link`-style copy: `copyShape(fromLane,toLane,session,{opposite})`
- session: `newSession()`, `addTarget`, `removeLane`, `rerollAll(session, masterSeed)` (every lane that is on and unlocked, each lane's seed derived from masterSeed), `varyAll`,
  `resize(session,lengthBeats)`, `serialise/parse` (validates untrusted JSON), `rematch(session, liveSet) -> {session, problems}`: after Live restarts, find each target again by track name + device name + param name, never guess when ambiguous
- history: `createHistory(session)` with `push,undo,redo,canUndo,canRedo,current,entries` (list of past results with label+seed, max 100)
- follow.mjs: `followNotes(notes, {shape, clipBeats, lengthBeats, beats, bend, byVelocity}) -> Point[]|null`, a line from 0 to 1 on the notes of a clip; the page fits it into the lane's range with `copyShape`
- audio.mjs: `readSound(ArrayBuffer) -> {rate, samples}|null` (WAV and AIFF; the page lets the browser decode the rest), `measure(sound, from, to)` in seconds, and `hear(pieces, soundOf, lengthBeats) -> {lengthBeats, step, loud, low, bright, hits:[{t,strength,low}]}` in beats.
  A piece is `{sound, knots:[{t, s}]}`: at beat t of the lane, second s of the file plays. follow-sound.mjs: `followSound(heard, {shape:'loud'|'low'|'bright'|'dip'|'hit', lengthBeats, ...}) -> Point[]|null`, a line from 0 to 1. Lines on hits can have more than 1000 points; the page refuses those. `soundStretches(heard, bar) -> {start,end}[]` where it can be heard, `soundOutline(heard, columns)` for a picture.
- song.mjs: lines for the parts of a song. `Part` is `{type:'intro'|'verse'|'build'|'drop'|'break'|'outro', beats, name?}`. `partsFromLocators(locators, {startBeat,lengthBeats}) -> Part[]`, `suggestParts(lengthBeats, bar) -> Part[]`, `roleOf(target) -> role`
  (`up`, `down`, `build`, `gap`, `none`), `songLine(parts, role, {bar, seed, lane}) -> Point[]` from 0 to 1, and `applySong(song, {lo, hi, usual})`. The page uses it for new lines. song-memory.mjs has what `session.song` keeps: `{parts:[{type,start,end,name?}], roles:[[laneId, role]], keep, seed?, lines?}`. `rememberParts` and `rememberedParts` are for the parts. `startOf(song, lane, bar, isFresh) -> {start, levels, edited}` gives a lane's line with the levels it was drawn at, and `relevel(start, levels, {lo,hi}) -> Point[]` gives it other levels, so that using the parts again changes nothing by itself. The page uses `followSong(lane, session, range, options)` (`web/edits.mjs`), which leaves locked bars alone.
- fit.mjs also has `combineLines(a, b, mix, {length, budget, tolerance}) -> Point[]`: one line from two, with their jumps
- variations.mjs: `makeTakes(session, {count, firstScene, seed, amount, fresh}) -> [{name, scene, session}]`, versions of a session for scenes in a row, the first unchanged; `unchangedLanes(takes)`,
  `tracksOf(session)`, `clipsInScene(clips, tracks, scene)`, `suggestScene(clips, {tracks, sceneCount, count})`
- record.mjs: `readMidi(data)`, `createKnob()` (follows the first knob that moves; positions, or steps 1/127 found by themselves), `createTake({tempo, beats, countIn, onMove, now, level})` with `add(v, ms)`, `at(ms)`, `lineTo(beat)` and
  `finish() -> Point[]` from 0 to 1, within 1.5/127 of the recorded values. web/record.mjs has the dialog, with the browser's MIDI access and the clock passed in for tests
- load.mjs: `loadLanes(session, {lengthBeats, lanes:[{target,points}]}, {clean, at}) -> {session, laneIds, locked, cleaned, tooLong, incomplete}` adds drawn lanes from automation read from Live; with `at` the line goes to that beat, once, and other bars stay, but a control without a lane is left out (`incomplete`) unless the part covers all bars; with `startBeat` the lane remembers its bars of the Arrangement in `lane.loaded`, and `movedLines(session)` tells which would go to others or be repeated; `offsetIn(session, {startBeat, lengthBeats}) -> at|null` for bars of the Arrangement; `cleanUp(points)` keeps within 1%
- presets: `makePreset(lane|session,name)`, `applyPreset(...)`, `BUILT_IN_PRESETS` (about 12 useful named recipes, e.g. slow filter drift, dub delay throws, sidechain-style duck, build-up, gated volume)
- links (`engine/links.mjs`): lanes that follow another lane. `updateFollowers(session, before) -> {session, stopped}` works out the followers of every changed lane, in order, so
  followers of followers are right too. `points` of a follower are ordinary points, so writing needs nothing extra. A follower that is edited itself stops following, unless its source is edited in
  the same action. A removed source also ends the link. `canFollow(lanes, laneId, sourceId)` is false for a loop. `parse` removes links to missing lanes and loops, and reports them.
- loops (`engine/loops.mjs`): lanes that repeat their first `recipe.repeatBeats`. All repeats are ordinary points. `setLoop(lane, beats, session)` and `stretchLoop(lane, factor, session)` return null when they cannot be done.
  `updateLoops(session, before)` gives every repeat the line of the one that was edited. Call it once for each finished action, before `updateFollowers`. Locked bars keep their line, and a lane whose repeats already differ is left alone.
- own shapes (`engine/shapes.mjs`): `makeShape(lane, name, session, range?) -> Shape|null` (null for a flat line), `applyShape(shape, lane, session, range?) -> lane`, `parseShape(raw) -> Shape|null`. Values go from 0 to 1 and are fitted to the lane's lowest and highest value.
  The store has them in `presets` with `kind: 'shape'`, because 0.3.0 keeps the presets that it cannot read.
- value texts (`web/scales.mjs`): `makeScale(texts)`, `textAt(scale, v)`, `valueOf(scale, typed)` and `finerValue`. `learnScale(target, texts)` keeps a scale, and `formatValue`/`parseValue` (`web/format.mjs`) then use it. Without one they show and take a percentage, except for steps, volume, sends, pan, macros and semitones.
### live/link.mjs, live/plan.mjs, server.mjs  (owner D)
- `createLink(call)`; `call(tool,args,{timeoutMs,repeated}) -> Promise<{result,isError,warnings}>`. `repeated` marks a question that the page asks all the time, which must not keep Curve from closing. Methods (all async, throw `LinkError{code,message}` with plain-English messages):
  - `status() -> {ok, live:version|null, problems:string[]}`
  - `readSet() -> {tempo, meter, tracks:[{path,name,kind:'midi'|'audio'|'group'|'return'|'main', automatable:boolean, devices:[{path,name,kind,depth}]}], scenes:[{index,name}]}` (rack contents included)
  - `targets(track|devicePath) -> Target[]` (raw min/max/quantized read with `ppal-live-api`), `mixerTargets(trackPath)`, `selectedTarget() -> Target|null` (parameter last clicked in Live: `live_set view selected_parameter`), `selectedId() -> string|null` (only its id, in one short call), `targetById(id) -> Target`, `selectedClip() -> {path, trackPath, trackName, scene, name, lengthBeats, warped, automated}|null` (the Session clip on the selected track in the selected scene), `loopRange() -> {startBeat,lengthBeats}`, `locators() -> [{name,beat}]`, `clipFor(trackPath, scene) -> {scene, name, lengthBeats}|null` (the clip that plays on the track, or else the one in the scene; the page takes the length and scene of the first lanes from it), `position(session) -> {playing, here, tempo, beat, loop}` (`live/position.mjs`: where Live plays, in beats from the start of the lanes; `here`: the place to write to is what plays; two short calls once the clip is known), `valueTexts(target, {from,to}?) -> string[]|null` (what Live shows for 49 evenly spread values, in one call of `str_for_value`; the only `call` that live/api.mjs lets through)
  - `plan(session, {scenesToCome}?) -> Plan`, `write(plan) -> Report`, `undo(report)` (Live's own undo, through `ppal-manage`), `play(session)`/`stop()` for preview of the session scene
  - live/takes.mjs: `planTakes(link, takes)` only reads; `writeTakes(link, planned, onStart) -> {results:[{take, plan, report, problem}], undoSteps, warnings}` writes scene after scene, stops after an unanswered call, and `undo` takes its result
  - `sessionClips()`, `automatedClips()`, `midiClips() -> [{path,trackPath,trackName,scene,sceneName,name,automated,midi}]`: Session clips. `clipNotes(path) -> {lengthBeats, notes:[{t,pitch,velocity,length}]}`: the notes that play, from the start of the clip's loop. `clipAutomation(path) -> {lengthBeats, meter, lanes:[{target,points,count}], notes}`: that automation,
    from the start of the clip's loop. `ppal-read-clip` gives every point as a number, with Live's curve numbers
  - Automation in the Arrangement cannot be read through Live's API. Live's own command Consolidate Time to New Scene copies it into Session clips. `sceneIds() -> string[]` shows when the new scene is there, and
    `sceneAutomation(scene) -> {lengthBeats, meter, lanes, notes, clips}` reads every clip in it. In the simulator, `sim.consolidateTime(start, length)` does what Live does
- live/originals.mjs: before the first write to a control in a Session clip, `write` keeps what the clip had for it. `changedClips() -> [{clip, originals}]` lists those clips, and `putBack(chosen) -> {done, problems, report}` writes the earlier lines back and clears controls that had none.
  The list is in Curve's server (`GET/POST /originals`, `{set}`), so the page and the device share it. What was put back stays in it, marked `isBack`, because Undo in Live can bring Curve's line back. The server keeps it in `originals.json`. Live gives clips other ids when it or a Set is opened again. `status().start` is another text then, and a clip is known again by its track and by the line that Curve wrote (`knownAgain`). The demo keeps its own
- live/sound.mjs: `audioClips()`, `clipSound(path) -> {lengthBeats, pieces}` for the loop of a Session clip, `audioTracks({startBeat,lengthBeats}) -> [{path,name,clips}]` and `arrangedSound(trackPath, {startBeat,lengthBeats})` for the Arrangement, worked out from Live's `warp_markers`.
  `soundFile(clipId) -> ArrayBuffer` comes from `GET /sound?clip=<id>` of Curve's server (sound-file.mjs). The server asks Live which file that clip has, so a page cannot ask for any other file.
- plan.mjs is pure: `makePlan(session, liveState) -> {steps:[{action:'create-clip'|'write'|'split', trackPath, where, laneIds, args}], notes:string[], needsConfirm:string[], blocked:[{laneId,reason}]}`.
  Session destination: one clip per track in that scene; empty slot on a MIDI track -> create an empty clip of the session length named "Curve"; audio track with no clip -> blocked with reason; a clip of another length -> note.
  `plan.mayReplace`: ids of lanes whose control has automation in Live (`automation_state`) when the destination is the Arrangement. Live does not say where that is, so the page and the device ask before the first write to a place (`questionFor` in web/write-check.mjs, which also covers `plan.splits`). `ui.own` keeps what needs no question: `lines` that Curve wrote, while the clip they are in is in Live, and `answers`, the places the user said yes to. Both end when `status().start` changes. The device sends `sure` with `write`: '' or the `key` of the question that got a yes. The answer `{outcome:'ask', key, text}` is a question.
  Arrangement destination: per track, write each clip that lies inside the range with the matching `slice`; gaps on MIDI tracks -> create empty clips; gaps on audio tracks -> blocked/note; a clip crossing an edge of the range
  -> needs splitting -> `needsConfirm`. Never delete or replace the user's clips. Return/Main track and tempo -> blocked with reason. Volume, pan and sends of a MIDI track without an instrument (`has_audio_output` is 0) -> blocked with reason, because Live 12.4.17 does not keep that automation.
  One `ppal-update-clip` call per clip with all its lanes in it (one undo step).
- Report `{ok, writes:[{laneIds,where,ok,message}], undoSteps:number, warnings:string[], stopped?:true}`; every warning and per-line failure from Live must reach it. Never report success for a partial write.
  It also has what `undo` needs to check its work: `clipIds`, `madeIds`, `changedClips`, `places` and `unsure`. `undoSteps` is the fewest steps that Live made. `places` says how the tracks, controls and scenes looked before and after the write, and `undo` goes on until they look as before. Give `undo` the report itself. When several reports become one, join these lists, and set `unsure` if any report has it; without them `undo` cannot notice that it undid something else.
- server.mjs: static files for web/, engine/, live/, sim/, vendor/ on 127.0.0.1:3360 (next free port if taken); `POST /live/{tool}` goes to the control surface through remote-script.mjs, which looks for it on ports 3370 to 3378 (`CURVE_LIVE_URL` names one address instead);
  `GET/PUT /store` keeps sessions and presets in one JSON file in the user's app-data folder (atomic write); reject any Host that is not localhost/127.0.0.1 and any foreign Origin; opens the browser when run directly with `--open`; `startServer({port,open})` exported.
- Curve's window: on a Mac, `window/Curve Window.app` in the folder of the installed version (made by `scripts/build-window.sh <folder>`) shows the page. `device/find-curve.js` opens it for the device, `install/start.mjs` and `device/launch.mjs`, with
  `/usr/bin/open -a "<path>/Curve Window.app" "curve-window://open?port=<port>"` and a port from 3360 to 3369. Without it (Windows, or Curve started from the zip) the web browser opens.
  It is in the zip, so an update brings it. The window gets a new port only when the user opens Curve again. Tests set `CURVE_OPEN` to a command that takes the place of `open`. Test: `test/device.test.mjs`.
- The device's layout is in `device/build-amxd.mjs`: the live.* objects have no colours or font of their own, so they follow Live's theme. A text never gets a `linecount`: Max keeps that count for the first text and makes the box narrow. After each action and every 3 seconds the script asks `GET /device/settings` for `{bars, auto, preview, write, adding}` and lights those buttons with `set`, which does not press them. `write` is `writeText` (`web/quick.mjs`): which lanes are not in Live yet, and where Write puts them. The page shows the same text. The answer to `write` also has `outcome`: written, partly, failed, first (the person has to do something before it can work) or unsure. `curve-picture.js` shows it over the lines, and the page's report has it in `data-outcome`. `picture` is `pictureOf` (`web/device-picture.mjs`): names, values and texts for each lane. The script sends them as `picture lane`, `picture texts` and `picture draw` to `curve-picture.js`. A click on the lines makes the device wide with `setwidth` to `live.thisdevice` and `script sendbox` to `thispatcher`, because Live has no expanded view for devices made in Max, and the height of a device is fixed. The width is not saved with the Set. The server reads the texts of each control from Live once (`readTexts` in `device-control.mjs`). `picture` is `pictureOf` (`web/device-picture.mjs`): for each lane that is on, its name, whether Live has it, and 140 columns of two values. `device/curve-picture.js` draws it in a `jsui`, which knows only older JavaScript. The script sends it only when it changed. Test: `test/device-picture.test.mjs`. An open page saves before it answers, because the settings are read from the file.
- Preview: the knobs follow the lanes while Live plays, and nothing is written. `live.remote~` in the device holds the knobs. It makes no steps in Undo and leaves the values in the Set as they are, so letting go (`id 0`) puts a knob back. The link is not saved with the Set (`_persistence: 0`).
  - `preview-control.mjs` (`createPreview`) runs in the server and decides. It sends the device `lanes`, `off`, `hold` and `alive` at `GET /preview/events`, and hears from it at `POST /preview/device`. The newest device in the Set moves the knobs. `POST /preview {on, session, written}` turns it on or off, and without `on` it replaces the lanes. `written` has the ids of the lanes that Live has already: Live plays those itself where their clip plays.
  - `live/preview.mjs` makes straight pieces of each line (`piecesOf`) and works out where each track is in its clip (`previewLanes`, `createPlaceReader`). `device/preview-listener.js` gives each lane a slot. `device/curve-preview.js` (older JavaScript) fills the slot's `buffer~`. `device/preview-patcher.mjs` has the objects that read it at Live's position.
  - A knob that is held counts as turned off (`is_enabled`), so nothing can be written to it. `createLink({letGo})` is called before a plan and before a write, and `askLive` in the server makes the device let go before every request that writes. The knobs are held again 1.2 seconds after the last one. The device lets go by itself when it hears nothing for 6 seconds, and when its script ends.
  - `web/preview.mjs` sends the lines of the page while they are drawn. The state comes back as `preview` on `/device/events`. The demo has no Preview, because it has no device. Test: `test/preview.test.mjs`. The device works without `preview-listener.js` and `curve-preview.js`: Preview then says that it does not answer. `node scripts/check-preview.mjs`, which is in the package, checks Preview in the real Live with the installed Curve, in a new Set without clips. It changes nothing in any other Set.
- The device's buttons: `device/curve-server.js` sends `POST /device {do}` with an action that `isQuickAction` (`web/quick.mjs`) knows, and shows the `text` of the answer `{ok, text}`. `device-control.mjs` first offers it to the newest page that listens at
  `/device/events` (`web/device-tasks.mjs`). The page has 1.5 seconds to claim it with `/device/take`, and ends with `/device/done`. Otherwise the server changes the file itself, and a page that was asleep loads it again. An action is claimed once, so it is never done twice.
  Without a page, a write that needs a decision is refused. Add Knobs runs in the server: each clicked control is handed on as the task `add`, and the device asks `GET /device/knobs` for the text to show until it ends. `web/knobs.mjs` has what adding and loading share with the page. `ui.autoWrite` in the saved file means that every change is written at once, but only while `ui.autoPlace` is the `placeKey` of the session, and while the last write is still in Live. `/device/events` also tells pages whether Add Knobs is on (`adding`), and `POST /device/stop` turns it off. `/device/steps` gives the page the changes made without it, for its history. Test: `test/device-buttons.test.mjs`.
### remote-script/Curve, remote-script.mjs
- A control surface in Python. It answers `GET /ping` with `{curve:true, scriptVersion}` and `POST /api/tools/{tool}` with `{result, isError, warnings}`, for this computer only and never for a web page. Requests wait in a queue, and Live's own thread carries
  them out in `update_display`. A request that Live did not start in time is given up, so it changes nothing later. The tools are named `ppal-*` because Producer Pal carried them out before 0.7.0, with the same arguments. Each create, write or split is one undo step. `ppal-connect` also answers `start`, another text after each start of Live and in each Set.
- Automation in the Arrangement is written by copying a Session clip that has it, because Live's API cannot write there. The clip is moved out of the way first: copying onto a clip closes Live. `arrangement.py` has the order and what happens when a part of it fails.
- `install/program.mjs` `placeScript` puts it into the User Library. The installer, every start of an installed Curve, and the launchers of the zip call it. Live loads it when Live starts.
- Checks: `test-real/README.md`.
### sim/sim-live.mjs, sim/server.mjs  (owner E)
- `createSimLive(options) -> {call(tool,args), state, undo(), ...}`: a simulated Live Set behind the same tool names, arguments and JSON result shapes that the control surface returns (the other tools answer as Producer Pal does, and `test/sim.test.mjs` compares them with recorded answers).
  Demo set: ~6 tracks (Drums MIDI+rack, Bass MIDI, Pad MIDI, Vocal audio, a return, Main), native devices, one configured third-party plug-in, one stepped parameter, scenes, arrangement clips including one that crosses bar lines awkwardly.
  Real rules: arrangement clip writes change the track lane only over the clip's span and give the clip a new id; lane cannot be read by tool (but is visible in `state`); out-of-range values refused; other tracks' ids refused; undo history; failure switches
  (`{offline, liveVersion:'12.3', lockEnvelopes, failNext}`).
- sim/server.mjs: serves it on 127.0.0.1:3370 as `/api/tools` for use with server.mjs.
### web/  (owner F)
- `web/index.html`, `web/app.mjs`, `web/style.css` and helpers. Plain ES modules, no framework, no external requests. `web/transport.mjs` picks: `?demo` or no server -> in-browser sim; otherwise `/live/{tool}`. Shows clearly when it is a demo.
- All lanes share one bar ruler (`web/ruler.mjs`), one zoom and one choice of bars. While bars are chosen, Generate and Edit change only those bars. `web/lane-view.mjs` is one lane's row, `web/graph.mjs` its line, and `web/inspector.mjs` the settings of the selected lanes.
- `web/edits.mjs`: pure edits of lines (speed, swing, depth, smooth, drawing, paste, swap, opposite pairs). `within(lane, session, range, change)` applies one to chosen bars and leaves locked bars unchanged. Test: `test/edits.test.mjs`.
- Every change goes through `commit()` or `draft()` in `web/app.mjs`, which call `updateFollowers`, so a lane and its followers change in one undo step. Undo restores the stored lines.
  Generate on all lanes skips followers. `web/follow.mjs` is the dialog for the link. The lane heading and the settings panel show it. Test: `test/links.test.mjs`.
- `web/preset-picker.mjs`: the dialog with a picture of every preset that suits the active lane, made by applying the preset to a lane that is not shown. Saving is in the settings panel, deleting is in Session > Saved presets.
- Editing a point, drawing and every Edit button leave locked bars unchanged, and so do presets. A result that changes nothing makes no undo step.
- `web/example.mjs`: the lanes that the demo starts with. They are never added when Curve is connected to Live.
- `web/playhead.mjs`: `createPlayhead({ask, onPlaying, onAnswer, canAsk, clock}) -> {start, stop, changed(playing), beat}` asks for `position` every 400 ms while Live plays and every 1500 ms otherwise, and works out the beat in between from the tempo. `createPlayheadLine` draws it.
- `web/report-problem.mjs`: the dialog behind "Report a problem…" (Help, and after a write that failed). `live/problem-report.mjs` makes the text: `buildReport(what, {withNames, withLanes})`, `hideKeys`, `hidePaths`, `createNameHider`, and `sessionInReport(text)`, with which Import opens the lanes of a report.
  `GET /report` (`report-log.mjs`) adds versions and the end of `curve.log`. Curve sends a report nowhere, and it must never hold the update key: `hideKeys` runs over the whole text last. Everything added to a report must be visible in the dialog. Test: `test/problem-report.test.mjs`.
- `web/toolbar.mjs`: `connectToolbars(rows) -> update()` makes each row of buttons one Tab stop, with left and right to move along it.
- `web/tails.mjs`: `createTails() -> {keep(next, before), clear()}` brings back the bars that a shorter length cut off. `within` (web/edits.mjs) sets `lane.part = {start, end, cuts}` while only some bars change, and `keepLocked` reads it.
- `web/map-mode.mjs`: `createMapMode({link, onTarget, onProblem, onChange, isBusy, isHidden, clock}) -> {start, stop, on}` asks for `selectedId` every 300 ms and calls `onTarget` once for each new control. `onSelected(target)` gets the control that was selected before. The page (Add knobs) and `device-control.mjs` (Add Knobs on the device) both use it. `connectMapMode` joins it to its button, its note and Escape.
### device/, launchers, INSTALL.md, scripts/build-demo.mjs  (owner G)

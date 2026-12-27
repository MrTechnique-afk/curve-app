# Changes

The part for a version is shown in Curve when it offers that version as an update.

## 0.8.4

- After this update, save your Set and open it again. Until then, the device looks as it did before.
- Three new buttons under Generate all, on the device and in the window. They use code from well-known synthesizer modules.
- Glide loop: a short random loop that changes a little each time round. It glides, or jumps with Smooth at 0%. All lanes change at the same moments.
- Step loop: the same in steps, where each step follows from the last one.
- Waves: up to four waves that follow and push each other, one for each lane.
- Glide loop and Step loop have a Repeats setting: 0% is always new, 100% is the same loop every time. All three stay in time with the bar.
- Two new presets: Loop that keeps changing, and Slow gliding loop.
- The device is as wide as before. The lines on it are a little narrower until you click them.
- The new buttons have only been tested with a simulated Live so far, not in the real one.

## 0.8.3

- After this update, save your Set and open it again. Until then, the device looks as it did before.
- Preview is new, on the device and beside Write in the window. While Live plays, the knobs follow your lines, and nothing is written. Reroll or change a line and you hear it at once. Press Write to keep it. Press Preview again, and every knob is back at its own value.
- Preview needs the Curve device in the Set, because the device moves the knobs. It can move 32 lanes.
- Preview turns Auto off, and Auto turns Preview off, because Auto writes each change.
- Preview has only been tested with a simulated Live so far, not in the real one. Try it in a copy of a Set first. It is off until you press it, and the rest of Curve works without it.
- Updates have one place, at the top of Curve's window. It looks for a new version, says when Curve is up to date, and turns green when there is an update.
- Curve looks for updates by itself when it starts, when the device loads, and once an hour. Nothing waits for it.
- When you open the Curve app and there is an update, Curve installs it by itself and says which version it is now. It does this only when Curve was not running yet, so never while a Set with the Curve device is open. If the update does not work, the version you had goes on.
- The device says when there is an update. After one, it says when the Set has to be opened again.

## 0.8.2

- After this update, save your Set and open it again. Until then, the device looks as it did before.
- The question before a write is short: "Are you sure?", which controls, and which bars. The rest is under Details.
- It comes once for each place in the Arrangement, and not at every write. Curve asks when it cannot know whether the automation there is yours, or when a clip has to be cut. It remembers your yes until Live or the Set is opened again, also after Undo.
- The device can ask it too, with Write and Cancel over the lines, so Curve's window can stay closed.
- With Auto on, Curve never answers that question for you. It waits until you press Write once.
- A click on the lines now makes the device itself wide, and the next click narrow. The separate window is gone.
- What is shown after a write is shorter.

## 0.8.1

- After this update, save your Set and open it again. Until then, the device looks as it did before.
- The lines on the device say more: the name of the knob, how far the line goes, the scale of the knob in its own units, and bar numbers. Hold the mouse over a line to read the bar, the beat and the value there.
- Click the lines on the device to see them larger, in a small window above Live. It also shows where Write puts them. Open Curve still opens the whole program.
- The device says "Curve is ready" and no longer a port number. The port is in the Max Console.
- On a MIDI track without an instrument, Curve now says that Live has no Volume, Pan or Send to automate there, before it changes anything. Before, it wrongly blamed Lock Envelopes.

## 0.8.0

- After this update, do this once: save your Set, quit Live and open it again. The part of Curve that works inside Live has changed.
- Undo in Curve now takes back a whole write in the Arrangement. Before, it stopped one step short in Live.
- Updates come straight from Curve's repository on GitHub, so every later version is one click on Update.
- The device in Live has a new layout in sections, with small buttons that use Live's own colours and font. The chosen length is lit, and Auto and Add Knobs are lit while they are on. The text on the left no longer breaks into single letters.
- Curve says what Write does: which lanes are only in Curve, and into which clip or bars Write puts them. The device shows it too. After a write, both say where to look in Live.
- Every press of Write says what happened, in the window and on the device: written and where, not written and why, or what you have to do first. When Live stops answering, it says that Live may have changed and that you should look there. While it runs, it says so.
- The device shows the lines themselves, with the name of each knob, so you can choose and write without opening Curve. Orange lines are not in Live yet, blue ones are. Click the picture to open Curve.
- One knob is quicker: click it in Live, choose what it does, such as Rise, Fall or Duck, and press Write. The row of simple lines stays over the lanes and follows the next knob you click in Live.
- A line that you chose or edited is safe when you add another knob: Generate then changes only the new lane, until you choose “All unlocked”.
- A knob whose clip is longer than the lanes makes them as long as that clip, and the other lanes repeat what they had. For a shorter clip, the new line repeats in its length.
- Put clips back reads the clips again before it starts, so it also works when Live was opened again while the list was open.
- When Add Knobs is on from the device, Curve's window shows it and can turn it off. The button on the device is lit.
- After you click a knob that has no lane yet, Generate does not change the lane that you selected before.
- New starts empty and stays empty until you add a knob or load automation, also when a clip in Live has automation.
- Song parts keeps lines that you edited by hand, unless you choose “Draw new lines”.
- In the Arrangement, a lane on an audio track shows the bars without an audio clip. Nothing can be written there.
- The list of saved sessions shows a picture of the first line and the names of the controls.
- Song parts says why a lane is not in its list.
- After Curve's window was closed and opened, Curve still knows which lanes are written. “Undo the last write in Live” is in the History menu.
- After Live was opened again, lanes stay “Written” if the Session clips still have the same lines, Write works at once, and Curve no longer offers controls that have a lane already.
- Variations: a lane that cannot be written no longer stops the scenes that have to be added.
- Report a problem leaves out the names of clips, and includes what the last question and the result of variations said.

## 0.7.2

- Put clips back as before Curve now also works after Live or the Set was closed and opened again, for clips that still have the line that Curve wrote. Before, the earlier line was forgotten, and after another write Curve could take its own line for the original.
- Fixed: after a write that split a clip in the Arrangement, Undo in Curve could leave the new clips there, because Live makes one more undo step than Curve counted for each write there. The same happened after other writes in the Arrangement. Undo now goes on until the tracks look as they did before the write. If something else was changed on them since, it undoes only the steps that it counted, and says what is left.
- Curve notices at once when Live was closed and opened again. Before, Write could be refused because a track “was moved or renamed”.
- When Curve is not connected to Live, it says every step, and Add Knobs and Write on the device say them too.
- The part of Curve that works inside Live has changed. If Curve asks for it, save your Set, then quit Live and open it again.

## 0.7.1

- Curve no longer needs Producer Pal. Curve has a part of its own that works inside Live, and the installer and updates put it in place. After this update, do this once: save your Set, quit Live and open it again, then choose Curve in a free Control Surface row in Settings > Tempo & MIDI.
- No device has to be in your Set for Curve to read and write it. You can delete the Producer Pal device from your Sets, or keep it for other things. The two do not disturb each other.
- A lane can have up to 1000 points in one clip. Before, lines with many bends reached the limit at about 400.
- Report a problem, in Help and after a write that did not work: Curve makes a text that says what happened, and you save or copy it and send it yourself. The whole text is shown first. Names from your Set are left out unless you include them. File paths and the update key are always left out.

## 0.6.0

- Song parts: say which bars are the verse, the build, the drop or the break, and all lanes on all tracks go along with it. A build rises and cuts exactly at the drop. In the Arrangement, Curve takes the parts from the locators in Live. The parts are remembered, and used again they change a line only where a part changed, also after you edited it. Parts can be added anywhere, and set how long the lanes are. One menu sets all lanes.
- Put clips back as before Curve, in the History menu: every Session clip gets the automation that it had before Curve wrote into it, however many writes there were. It works until Curve is closed, also after Undo in Live.
- Load automation from the Arrangement, from all tracks at once. Load automation shows the steps in Live, and Curve does the rest. If you have lanes for the Arrangement already, the bars go to the same bars in them. A control without a lane then needs all bars of the lanes, so that Write does not flatten the others.
- Follow a sound, in the menu of a lane: the line follows how loud or bright an audio clip is, its bass, or its hits. It reads a Session clip, an audio track in the Arrangement, or a file that you choose. It changes only the bars where the sound plays, and shows these bars with the sound behind the line.
- New and Open keep the lanes that you had not saved: the last 20 are under Session > Open, marked “not saved”. The selected lanes stay selected when you open Curve again.
- Before Curve writes into the Arrangement, it names the controls that have automation already and asks. It also says when loaded lines go to other bars than they came from, or are repeated in more bars. Curve cannot read or put back automation there.
- Fixed: a change made just before the window closed could in rare cases be replaced by the save before it.
- Fixed: Follow notes and Record a knob did not draw their line.
- Together, a new way to generate: all lanes rise and fall at the same time, and each has a pattern of its own. It works across tracks. Reroll one lane to change only its pattern, or all lanes to change the movement too.
- Add Knobs on the device: press it, then click knobs in Live. Each one becomes a lane, and Curve's window can stay closed.
- Write every change (Auto on the device): each change is in Live a moment after you make it, so you hear it without pressing Write. It is off until you turn it on. It keeps to one place: after another scene, another length, or an Undo in Live, it waits until you press Write. Each write is a step in Live's Undo.
- When the clip that is selected in Live already has automation, its lanes appear by themselves. If you have lanes already, Curve offers the missing ones.
- The empty page shows what to do first, with one button to start. Add knobs replaces both Add last clicked control and Map mode.
- Cmd+1 and Cmd+2 make the snap grid finer and coarser, Cmd+3 switches triplets and Cmd+4 turns snap on or off, as in Live. In a web browser, the browser may keep these keys.
- The device has buttons for Together and Opposite.
- Generate, Reroll and Vary change only the selected lanes once you click a lane. “All unlocked” switches back to every lane.
- Build and the shapes cover exactly the bars you choose, and drop at the end of them. A cut at the edge of the chosen bars stays when you generate beside it.
- Making the lanes shorter and then longer again brings back the bars that were cut off.
- After a write, Curve says which automation it replaced and which clips it added. It also notices when you undo or change that write in Live.
- Undo no longer changes the scene that Write goes to, except when it takes away the first lanes. Undo after looking through History goes back one change at a time.
- Pasting a whole lane into some bars takes the same bars of the copied line.

## 0.5.0

- On a Mac, Curve opens in a window of its own instead of your web browser. It stays above Live, and keeps its size and place.
- The keys you press in Curve's window stay in that window, so Space, Delete and Cmd+Z do not reach your Set.
- The device in Live has buttons that generate and change all lanes, set their length and write them, without opening the window. If the window is open, its lanes change too, and its Undo has every step.
- Open Curve also works while Curve is starting, and starts Curve again when it has stopped.
- To get the window in a Set that is open, close the Set and open it again after the update. The window needs macOS 12.3 or newer. Recording from a MIDI controller still needs Chrome.

## 0.4.0

- Every lane can have a loop length of its own, such as 3 beats, 3 bars or any number of beats. That also works for lines you drew, loaded or recorded. An edit in one repeat changes all of them, and ½ speed and 2× speed change the length of the loop.
- Values are shown as Live shows them, such as 1.25 kHz or −6.0 dB. You can also type them: for a point, and for the lowest and highest value of a lane.
- Save a line, or some bars of it, as a shape of your own, and use it on any lane.
- A line over all lanes shows where Live is playing. You can turn it off under View.
- Starting is quicker. The first lanes take their length and scene from the clip on their track, and the tools appear with the first lane.
- Many lanes are easier to work with: lanes get lower to fit the window, a field finds lanes by name, and menus lock, turn off, remove or fold all lanes or those of one track.
- The tools take less room, and each row of buttons is one stop for the Tab key.

## 0.3.0

- The page is new. All lanes share one row of bar numbers, one zoom and one choice of bars, and you can generate and edit many lanes at once.
- Eight new ways to generate a line, such as Riff, Wobble, Gate and Kick duck, more shapes, and presets with pictures.
- Load automation that a Session clip already has, and clean up recorded moves.
- A lane can follow another lane, or the notes of a clip.
- Map mode: every control you click in Live becomes a lane.
- Record a line by moving a knob on a MIDI controller, in a browser that supports it, such as Chrome.
- Write several variations to a row of scenes, and compare them in Live.
- Many fixes. The most important: Curve no longer writes to the wrong clip, device or send after things move in the Set, and Undo checks that it takes back its own write.
- Fixes for saving: opening the page can no longer erase saved sessions that it cannot read. Saving goes on after a lost connection.

## 0.2.0

- Curve has a Mac installer. It brings its own copy of Node and puts the device in Live's browser.
- Curve can update itself. A button appears at the top of the page when there is a new version.
- Your saved sessions are copied to a backups folder whenever the version changes.

## 0.1.1

- After writing to the Arrangement, Curve says when a track still follows a Session clip.

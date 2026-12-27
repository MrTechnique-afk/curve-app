# Installing Curve

**Writing to clips in Session and in the Arrangement, and undoing it, were tested in Live 12.4.17 on a Mac. Everything else,
the device included, has only been tested against a simulated copy of Live. Use an empty test Set first.**

## What you need

- **Ableton Live 12.4 or later.** To see your version: on a Mac, open the **Live** menu and choose **About Live**. On
  Windows, open the **Help** menu and choose **About Live**.
- **Max for Live** for the Curve device. Live Suite has it. Without it you can still open Curve's window, but nobody has
  tried that yet.

Nothing else has to be installed. If you used Curve with Producer Pal before, see [the last part of step 2](#2-choose-curve-in-live).

## 1. Install Curve

### Mac: the installer

1. Download the newest `Curve-<version>.pkg` from
   [Curve's releases](https://github.com/MrTechnique-afk/curve-app/releases/latest) and double-click it. macOS says that Apple could not verify it. This appears because Curve is not registered
   with Apple, which needs a paid developer account. Click **Done**, not **Move to Trash**.
2. Open **System Settings > Privacy & Security** and scroll down to **Security**. Click **Open Anyway** next to the message
   about Curve. The button is there for about an hour after you tried to open the file. Confirm, and enter your Mac password
   if asked. The exact words differ between macOS versions.
3. Go through the installer. It installs for your user account only.

At the end, Curve opens in its own window. You need the installer once. After that, Curve updates itself.

If you have Curve 0.4.0 or earlier, it opens in your web browser. An update inside Curve, or the newest installer, adds the
window. Then open your Set again, so that Live loads the new device.

The installer puts these things on your Mac:

- **Curve** in the **Applications** folder inside your home folder. It has its own copy of Node, so you do not need to
  install that.
- The Curve device in Live's browser, under **User Library > Presets > Audio Effects > Max Audio Effect > Curve**. If Live
  has never been opened on this Mac, open Live once, then open Curve again.
- The part of Curve that works inside Live, under **User Library > Remote Scripts > Curve**.

If you used the zip of an earlier version, delete that Curve folder after the installation. In Sets that have the old Curve
device, replace it with the one from Live's browser. Your saved sessions and presets are found by themselves.

### Windows: the zip

Right-click the zip, choose **Extract All**, and move the **Curve** folder to a place where it can stay, such as Documents.
Keep everything in the folder together. This Curve does not update itself. Then double-click
**Start Curve.bat** once. It puts the part of Curve that works inside Live into your User Library, under **Remote Scripts**.

## 2. Choose Curve in Live

You do this once.

1. If Live is open, save your Set. Quit Live and open it again. Live only looks for new control surfaces when it starts.
2. In Live, open **Settings > Tempo & MIDI**. In an unused **Control Surface** row, choose **Curve**. Leave **Input** and
   **Output** on **None**.
3. In Live's **Options** menu, make sure **Lock Envelopes** has no tick. When it is on, automation written to the
   Arrangement does not reach the track.

This works for every Set. No device has to be in a Set for Curve to read and write it.

**If you used Curve with Producer Pal before:** Curve does not need it any more, and you can delete the Producer Pal device
from your Sets. If you use Producer Pal for something else, keep it. Both can be chosen, each in a Control Surface row of its own.

## 3. Start Curve

Use either way. If you use both, the second one uses the Curve that is already running.

**From Live.** Drag the Curve device onto a track: the Main track, a return track, an audio track, or a MIDI track that has
an instrument. On a Mac it is in Live's browser, see above. On Windows, drag **Curve.amxd** from the **device** folder inside
the Curve folder, and do not copy it to another place on its own. The sound passes through unchanged. When the device says
**Running**, click **Open Curve**. On a Mac, Curve's own window opens. On Windows, Curve opens in your web browser. If Curve
is still starting, it opens when it is ready.

**The other buttons on the device** work on your lanes without opening the window. Add the lanes in the window first.
**Generate** and **Change** are for every lane that is on, not locked, and does not follow another lane. **Write** writes the
lanes to the scene or bar that is chosen in the window. **Undo** takes back changes to the lanes, but not what was written to
Live. For that, use Live's own Undo. When something needs a decision, such as splitting a clip, the device says so and writes
nothing.

**Without the device.** On a Mac, open **Curve** with Spotlight (Cmd+Space, then type Curve). Its window opens. Curve stops
by itself three hours after the last window and device are closed. To record from a MIDI controller, open
http://127.0.0.1:3360/ in Chrome while Curve runs, because Curve's window cannot use MIDI controllers.

On Windows, double-click **Start Curve.bat** and keep its window open while you use Curve. This needs Node.js. If it is not
found, the window tells you how to get it. If Windows shows "Windows protected your PC" and you got Curve from a source you
trust, click **More info**, then **Run anyway**.

### Updates (Mac)

Curve looks for new versions in its public repository on GitHub. You do not need an account or a key.
It does so by itself when it starts, when the device loads in Live, and once an hour. **Look for updates** at the top of its
window does it at once. Otherwise nothing is installed until you press the button. Only when you
open the Curve app and Curve was not running yet, it installs a waiting update by itself.

Some updates also change the part of Curve that works inside Live. Curve then asks you to restart Live.

When there is a new version, the button turns green and says **Update to** and its number, and the device in Live says so too. One click downloads it, starts it and reloads
the window. If the new version does not start, the one before it goes on. If it starts but stops again before its page opened,
Curve uses the one before it the next time. Curve copies
your saved sessions to the **backups** folder beside them at every change of version. You can also go back by hand: open the installer of an earlier version.

## 4. Plug-in parameters

Curve can use all parameters of Live's own devices. For a VST or AU plug-in, choose the parameters first:

1. On the plug-in's device in Live, click the small triangle in the title bar to show its panel.
2. Click **Configure**.
3. In the plug-in's own window, click or move each control you want to use. It appears in the panel.
4. Click **Configure** again to finish.

## 5. First try

1. Make a new, **empty** Set. On a MIDI track, add one of Live's instruments, such as Drift.
2. Start Curve and open its window.
3. At the top, it should say **Connected to Live** and your version of Live.
4. Press **Add knobs**, on the Curve device or in its window. Then click a control on the instrument in Live, such as the
   filter frequency. A curve appears in Curve.
5. Press **Add knobs** again to stop adding, then press **Reroll** until you like the curve.
6. At the bottom, choose **Session** and an empty scene, then press **Write**.
7. In Live, open the new clip and look at its **Envelopes** to see the curve. Check that you can bend it by hand.
8. Check undo. In Live, change something small, such as a track's name. In Curve, press **Reroll**, then **Write**
   again. In the report that opens, press **Undo this write in Live**. The earlier curve should come back, and the new track
   name should still be there. If the name changed back too, stop using Curve's undo and use Live's own instead.

## If something goes wrong

Press **Help**, then **Report a problem…**, and write what happened. Curve shows the whole report. Save or copy it, and send it to
the person who gave you Curve. Curve does not send anything itself. Names from your Set are only in it if you tick the box for them.

If you receive a report: **Session > Import file** opens the lanes in it.

## Removing Curve

1. In Live, set the **Control Surface** row back to **None**. Delete the Curve device from your Sets.
2. Quit Live. In your User Library, delete the **Curve** folder in **Remote Scripts**.
3. On a Mac, delete **Curve** from the Applications folder in your home folder, and the **Curve** folder from
   **User Library > Presets > Audio Effects > Max Audio Effect**. On Windows, delete the Curve folder.
4. Your saved Curve sessions and presets, and on a Mac the updates, are in one separate folder:
   - Mac: `~/Library/Application Support/Curve` (in Finder, choose **Go > Go to Folder…** and paste it)
   - Windows: `%APPDATA%\Curve` (paste it in the address bar of File Explorer)
5. If you turned on updates, delete **Curve updates** in the Mac's Keychain Access app, and the key on GitHub.

Automation that Curve wrote stays in your Sets.

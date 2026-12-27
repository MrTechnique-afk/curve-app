# Curve

Curve writes and randomises automation on tracks, devices and plug-ins in Ableton Live 12.4 or later. You choose
parameters, make curves for them in Curve's window (on Windows, a page in your browser), and Curve writes them into Live
as normal automation that you can edit by hand. Curve makes no sound.

Writing to clips and undoing it were tested in Live 12.4.17 on a Mac. Everything else, the device included, has only been
tested against a simulated copy of Live. Use an empty Set first.

- To install and start it: [INSTALL.md](INSTALL.md)
- Licences and credits: [LICENSES.md](LICENSES.md)

Curve reads and changes your Set through a control surface of its own, which the installer puts into your User Library. Parts
of it are adapted from Producer Pal by Adam Murray (MIT License). Curve is not affiliated with Producer Pal, and does not need
it. Everything runs on your own computer.

## For developers

No dependencies and no build step. Node 18 or later. These commands need the source folder, not the packaged zip.

| Command | What it does |
| --- | --- |
| `node server.mjs --open` | Starts Curve and opens the page in the browser |
| `node sim/server.mjs` | Starts a simulated Live, on the port where Curve looks for the real one. Close Live first |
| `node --test` | Runs the tests |
| `node device/build-amxd.mjs` | Writes `device/Curve.amxd` |
| `node scripts/package.mjs` | Writes the zip for users to `dist/` and starts Curve from an unpacked copy |
| `node scripts/build-demo.mjs` | Writes `dist/curve-demo.html`, one file with a simulated Live. Needs esbuild: set `CURVE_ESBUILD` to its package folder |

### The control surface

`remote-script/Curve` is the Python that Live runs. Live only loads it when it starts, so restart Live after a change. It
writes to Live's `Log.txt`, with `Curve` before each line. When its answers change in a way that `live/` depends on, raise
`VERSION` in `version.py` and `SCRIPT_VERSION` in `live/api.mjs` together: Curve then asks users to restart Live after the
update. `test-real/README.md` describes how it is checked without Live. `node server.mjs` does not put it into the User Library,
but `Start Curve.command` and `Start Curve.bat` do.

### Installer and updates

`install/` holds what the installed Curve uses to put versions in place, start them and update them. `scripts/build-pkg.sh`
makes the Mac installer and the zip, both with the window program from `scripts/build-window.sh`, and `scripts/check-pkg.sh` tries it out. Both need a Mac, so GitHub Actions runs them
(`.github/workflows/installer.yml`).

To release a version: change `version` in `package.json` and add its part to `CHANGELOG.md`. Then push it to a branch named
`release/<version>`. When all checks pass, the workflow makes the release, and installed copies offer it as an update. A
branch named `preview/<version>` makes a pre-release, which is not offered. From
0.8.0 on, installed copies also look in `updates/` on the main branch, so a new version needs neither a Mac nor a release:
set the version in `package.json`, describe it in `CHANGELOG.md`, run `node scripts/make-update.mjs`, and merge. Only a change of
`install/mac/window.m` needs a Mac once. Updates replace Curve but
not its copy of Node. A release that needs a newer Node must say so in `engines` in `package.json`: Curve then sends users to
the installer.

The window program is in the zip, so an update brings it too, also to a Curve from before the window. A window that is open
during an update goes on with the old program until **Open Curve** is clicked again.

Updates come from the public repository in `REPOSITORY` in `install/updater.mjs`. A private one needs an access key. Before
changing it, release one version from the old place that has the new address in it.

In the packaged zip, the documents are `.txt` files so that they open with a double-click.

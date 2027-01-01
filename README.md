# Huddle hub

Runs one Huddle installation for several projects on one machine:
- accounts, devices (a PC and a phone per person), invites and phone pairing;
- projects and who may open which, as owner or developer;
- a [host](https://github.com/PuyaYavari/huddle_host) per project, started when someone opens it and stopped when it's idle;
- one address (port 7420) that forwards each project's connections to its host;
- the desktop app's installer and updates, the phone app, and phone notifications (Web Push).

Part of **Huddle**: one Claude agent, several developers. Setup, user guide and architecture are in the [root repository](https://github.com/PuyaYavari/Huddle_Root). Start with [docs/setup.md](https://github.com/PuyaYavari/Huddle_Root/blob/master/docs/setup.md).

## Build and test
Node.js 24 or newer, git. The hub uses the host by path, so check both out side by side (the root repository does this with submodules) and build the host first.
```sh
cd ../host && npm install && npm run build
cd ../hub && npm install
npm test          # build + Vitest; starts real host processes, no Claude calls
```

## Run
```sh
node dist/cli.js start --owner <your name>     # the first start prints your invite code
node dist/cli.js publish-app                   # serve the desktop app and the phone app built in ../client
node dist/cli.js status
```
Code structure and conventions: [CLAUDE.md](CLAUDE.md). Decisions and their reasons: [features/](features/README.md).

## Contributing
See [CONTRIBUTING.md](https://github.com/PuyaYavari/Huddle_Root/blob/master/CONTRIBUTING.md) in the root repository. Security problems: [SECURITY.md](SECURITY.md).

## Licence
[MIT](LICENSE)

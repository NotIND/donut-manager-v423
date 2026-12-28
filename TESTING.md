# Donut Manager 4.23 verification

Built from 4.22 on Node 24.24.0. The tests use generated terrain, local data and mock clients.

## Release checks for 4.23

The Java 1.68.0 protocol keepalive handler reproduced the 30,000 ms timeout with block traffic continuing. A four-hour virtual clock test sends other packets every ten seconds and keepalives every minute. It confirms exactly one reply per request and one retry after total silence. Other cases cover negative and large IDs, shutdown, write failures, isolation, the original and optimized block handlers, and stream order. A separate offline replay used the pinned Mineflayer block handlers and 1.68.0 decompressor with a fixture world and 73,812 generated changes. The installed serializer check runs on the VPS before deployment.

Bedrock tests queue 270,000 generated packets, crossing both former thresholds, and check order and delivery without a local disconnect. More tests cover 73,812 hot block changes, redstone state and layer updates, negative coordinates, 32-bit hash IDs, all nine supported protocol layouts, secondary listeners and malformed data. Additional worker tests verify that asynchronous route checks keep the game loop responsive and pause sessions whose tunnel fails verification.

Run `node scripts/bench-farms.cjs` for a 15-second local test with real timers. The test used 391,725 generated block updates per edition and observed a 62 ms maximum input gap on this machine. Run `node scripts/bench-farms.cjs --long` for 767.8 seconds of accelerated test time with 20,051,097 generated changes per edition, 14,569 Bedrock challenges and 52 Java keepalive requests. Both completed with no missing responses. This uses actual receive scheduling, simulated Java block notifications and generated compressed Bedrock batches. It cannot measure live server policy, the production VPN, hardware capacity or farm yield.

## Earlier 4.22 checks

The old catch-up threshold was reached in the reported session. That path could block the 50 ms input timer. The peer supplied no game-level reason in the screenshot. These tests target client stalls, not server policy or internet availability.

One test puts 211,809 retained packets through the old 32,768 boundary and advances the clock by 1,875 ms. It checks that processing stays bounded and every packet arrives in order. A second test streams a single batch with 211,809 remote updates and verifies frame order across yields. Other cases cover 64-bit player IDs, malformed lengths, split-screen headers, mob markers, lifecycle cleanup, capacity exhaustion, a terminal reason and priority latency handling.

The 93-second simulated manager test includes 214 chunk packets, 1,354 challenges, the player's tick reference of 959, a 32-chunk request and a 16-chunk server report. It injects code 21 and verifies one reconnect at the saved radius. The independent real-time benchmark uses synthetic deflated records, real timers and a small test codec. Run it on a test host with `node scripts/bench-bedrock-burst.cjs --long`. The 93-second run processed 19,698,237 generated world records and 1,354 simulated replies with no remaining queue. The largest observed stationary input interval was 126 ms. These numbers depend on hardware and packet mix. There was no live game session.

An additional local replay ran 2,560 encrypted frames through the pinned 3.61.0 Connection and encryption implementation, with 211,809 generated remote updates and 20 order markers. All frames were consumed in order. The VPS upgrade checks the installed game serializer with the new receive path before it replaces the application.

## Earlier 4.21 checks

The Bedrock replay starts from obsolete 4.20 retry fields and tests an 82.9-second session with a 10.1-second receive gap, code 22, a 13-chunk server report and 32 saved. It verifies the client sends 32 through that retry and later short retries. Sustained traffic tests cover code 21, 20 Hz input and worker restart. This is a simulation of the reported conditions. It cannot determine what caused a live connection to end.

Receive queue tests cover 100,000 synthetic packet buffers, original order, yielding between clients, queue bounds, a delayed listener, a kick and stale callbacks. The tests use local event emitters. They do not establish a live network throughput guarantee.

The dashboard test adds worker 6 and checks the new selection and management dialog. Worker tests exercise slots 6, 12 and 32, concurrent add requests, invalid slot IDs and older installations. The broker test covers provisioning through 32 with mocked systemctl. Encrypted transfer tests restore the worker count and private slot 32 credentials. Real host networking, OpenVPN and systemd still require the VPS.

A separate eight-second local test sent 626,000 synthetic world events through the ordered receive queue with a lightweight test decoder and real timers. All 626,000 drained, the peak wait was 78 ms, and 157 stationary inputs and 122 simulated latency replies went through the outbound path. This tests scheduling under load. It does not measure full game packet decoding, internet performance or server acceptance. Another loopback check compared 2,594 compressed UDP frames byte for byte with a test encoder.

The helper installer was also exercised with paths redirected to a temporary tree and local file ownership. The checks covered a first install, reinstall with a worker count of 32, preservation of existing fixture credentials and rollback on an injected failure.

## Earlier 4.20 checks

New tests move Java and Bedrock bots to a nearby wrong platform and a different floor. They check that a misleading teleport message does not cancel recovery, the original mark survives, returning there cancels the timer and a stale callback sends nothing. Other cases cover a world change without a position, numeric Bedrock player corrections, vehicles, a menu delaying recovery, silent random landings, cold starts with older guessed locations and manual marks.

The busy farm tests exercise 50,000 entity additions with removals and ID reuse. Synthetic 129.7-second connections maintain 2,594 stationary input ticks each. Repeated peer closes during sustained world traffic test the former 4.20 distance fallback (removed in 4.21), unaffected accounts, saved settings, restart and restoration after five minutes. Separate fixtures check that chat floods and isolated bursts do not trigger the trial. No test determines why a particular live server disconnected.

Old Off and Auto profiles exercise always-on input, saved heading, Hold sneak and reconnect. The installed codec check includes stationary and sneak packets for all nine listed versions. Run that check on the installation with its pinned dependencies.

## Earlier 4.19 checks

The 129.7-second simulation recreates the reported totals for 215 chunks, no viewer requests, 2,000 replies, 2,524 inputs and 4,075 local handoffs, with a last observed server tick of 1,354. Packet timings and the initial pause are synthetic. The actual timing and reason for the disconnect are unknown. The next simulated connection sends 2,594 stationary inputs in 129.7 seconds, all 2,000 ordered replies and a loading confirmation across 2,594 batches. The test checks the requested 32 chunks, heading, sneak, profile isolation, saved uptime and Stop.

A separate local UDP check ran the 3.61.0 Connection and Framer with a test encoder and sent 2,594 compressed frames to a loopback socket. The receiver compared every byte. Run `node scripts/check-bedrock.js` on the installed host to repeat the offline queue check with its real serializer and a local adapter. This also runs in the upgrade preflight. Live RakNet delivery and server policy remain unverified.

Regression tests cover stale airborne corrections, slabs, ledges, carpets, closed trapdoors, delayed loading screens, late disconnect reasons, queue deadlines and counters beyond six retries. The test for Stop also checks that late callbacks cannot restart a stopped account.

## Earlier 4.18 checks

The new replay simulates a peer close 148.4 seconds after spawn, 2,342 latency requests, 215 chunks, 0.1 seconds since set_entity_data and no viewer. It checks a single retry, automatic regular input, a ten-minute virtual run with 12,000 inputs, and ordered replies grouped in synthetic bursts of eight. It also checks independent profiles, saved input choices, failure fallback and Stop. Run `node --test tests/bedrock-repair.test.js tests/bedrock-input.test.js tests/dashboard-live.test.js tests/reliability.test.js`.

A separate loopback check used the pinned 3.61.0 Connection and Framer source with a small test encoder for latency packets. All 293 compressed frames crossed localhost UDP byte-for-byte. The target host preflight runs the batch test using its installed codec with a local send adapter. These checks cannot establish receipt over a real session, the reason a peer disconnected, or server acceptance of input.

## Earlier peer-close and direction checks

Run `node --test tests/bedrock-repair.test.js tests/manager.test.js tests/view-autofix.test.js` to exercise the changes. The new tests replay a code 21 peer close at 116.9 seconds with 216 received chunks, 0.1 seconds since the last packet and zero viewer requests. They exercise repeated closes, restart, stability reset, immediate in-order latency replies, a rejected send, concurrent profiles and Stop. This is a timing simulation. It cannot establish the remote reason for a specific disconnect.

Direction checks cover automatic and manual home, a Bedrock menu, late rotation-only and prediction packets, Java chunk loading, a pending teleport at spawn, a change during death, periodic sneak input, Clear, a new saved angle, and preview follow after landing. The host preflight includes packet round-trips for the Java look, Bedrock latency echo and handled teleport flag. A live verification needs an authorized Java and Bedrock account. Save a level heading, teleport to a destination set with a different pitch, verify it after five seconds, and check Activity for any further disconnect reason. The build tests do not sign into either game.

## Earlier recovery regressions

Run `node --test tests/maintenance.test.js` for the recovery simulations. The 27 respawn tests cover death at home or away, duplicate events, another dimension, delayed or reordered position and health, old menus, another player dying, command restrictions, repeated deaths, a reconnect, a stalled respawn and Stop. The upgrade tests check saved farm files and the new module when migrating from 4.14 and 4.15.

The Bedrock preflight in `scripts/check-bedrock.js` uses the installed serializers to round-trip both outgoing respawn packets. The release environment used mock clients and checked field names and action codes against the nine supported protocol schemas. The installed live encoders, accounts and server were unavailable here. A live check should verify an authorized test account respawning once at its mark and once away. Confirm that the first case has no home request and the second has one after the wait.

Both editions exercise the complete delay sequence including three consecutive 30-minute intervals. Repeated maintenance and reopening messages leave the next due time unchanged. A reconnect and worker restart during a half-hour wait preserve the deadline. Returning to the marked spot cancels a stale callback. The upgrade test checks that a 4.14 farm file and recovery journal survive unchanged.

The viewer tests check actual textured centre pixels on a thin wall at 53 blocks in both editions, a wall at 29 blocks in a dense scene and a Java wall at 373 blocks in the 24-chunk view. Bedrock fixtures cover out-of-order subchunks, expiry, high-altitude landing, cache bounds and block updates. The dashboard test checks that 24 chunks requests 384 blocks.

Run `node --test tests/maintenance.test.js` to check the 4.23 behavior. Ten five-hour simulations use mock clients and a virtual clock. For each edition the marked stationary bot sends no home commands after Stop and Start. An unmarked, stationary bot with no reply sends one request and pauses. Three away scenarios cover a spawn jump, a learned landing and a user mark. Recovery stays active when the server never announces reopening. The known-target simulations reject a wrong teleport before and after a worker restart. After returning they advance 15 more minutes without another request.

Tests that previously expected blind resubmission on a silent first login now include an observed spawn relocation to exercise continued retries. Separate tests cover unknown stationary logins, delayed teleports, explicit manual commands, dimension aliases, changes to the home command and server, 4.13 mark migration, API controls, profile isolation and worker restarts. The deployment tests include simulated in-place upgrades from 4.13 and 4.14.

The AFK tests observe the Java settings writer and Bedrock radius request with the viewer closed. They simulate a smaller server report, local setting drift, a failed temporary distance restore, distant columns and requests for advertised sections. The largest test range is a 512-block radius. The command tests include stalled outgoing buffers with continuing inbound traffic and delayed menu failures. These are controlled regressions. No test can guarantee a particular server will accept a command or simulate a requested radius.

Run `node --test tests/terrain412.test.js` to replay synthetic player views. The cases include a delayed Bedrock teleport with 1,089 supplied columns, a shorter relocation, partial and mixed sections, palette mismatches and PNG replacement. Java tests check a roof over a floor, high farms, missing columns and an unloading column. The 16-chunk test checks actual layer vertices beyond 250 blocks. The 32-chunk test checks that supplied terrain produces geometry beyond 500 blocks in both editions. These checks do not measure live DonutSMP availability or a specific phone GPU.

Java and Bedrock replays cover a 30-minute freeze at the farm, a late disconnect, a random spawn, over an hour of silent maintenance and cancellation on return. They also exercise a rejoin at the previous farm, short teleports, late callbacks, manual overrides and permission errors. Bedrock tests cover position resets, prediction corrections and two unanswered menu requests during a freeze. Java tests check entity movement without a forced move event.

The synthetic tests feed 10,000 death notices through the Bedrock text listener, simulate a swallowed transport exception, verify the order of queued actions, and test settings retry, cancellation, cooldown and reconnect. They exercise head direction, rapid taps, an exact level pitch, clearing, reconnects, held sneak and a simulated 20 Hz clock. Two worker profiles save different angles and submit 32 chunks while the mock servers report 8 and 12. An empty initial preview must expand to the selected range. Both editions retain vertices more than 250 blocks away in dense scenes under three graphics budgets. Missing advertised sections have a three-attempt cap.

The installed preflight runs the real Mineflayer settings writer and Bedrock serializers locally on the target host. It checks a radius of 32 and the Bedrock rotation fields. The head controls do not send movement vectors. Inspect the saved, local and server values separately after the real bot joins. A protocol check cannot determine a live server's cap.

## Bedrock commands and returning home

Run `node --test tests/bedrock-repair.test.js tests/maintenance.test.js` to replay synthetic Bedrock and Java sessions. One replay receives unrelated public chat while three commands are unanswered. A single retry chain replaces that client and leaves a second bot connected. Tests cover a matching command ID, a menu, the cooldown on resets, a change of dimension, a cancelled teleport, a random-location search, other players, permission failures, delayed teleports and Stop. The saved destination is checked without requiring a maintenance notice first.

These checks cannot determine the cause of a particular remote server ignoring a command. They cannot verify that a saved home exists or that a forced teleport went to the correct farm. Installed packet encoders are checked by the Ubuntu upgrade before the copy.

## Wide Player view

Run `node --test tests/range49.test.js` for the extended range. Generated Java and Bedrock worlds exercise the compressed API and the actual CPU renderer. Both produce textured geometry beyond 250 blocks, with a 65 × 65 × 32 close grid and a separate sampled surface out to 256 blocks. Tests also cover missing chunks, a server-side block update, distant Bedrock request offsets, an expired wide view and the temporary distance cap. The visual checks use a software canvas and simulated browser APIs.

## Player view AutoFix

Run `node --test tests/view-autofix.test.js` for 18 focused cases.

- A 33 × 32 × 33 sample at the smallest selectable 16-block range with 11 occupied layers and 30 exposed faces per block produces 359,370 quads. Replaying that load against the 4.7 mesh builder reproduced the reported exception. The new renderer counts the exposed faces before allocation, draws the closest bands, and restores full range for a lighter frame.
- Stress checks cover 16, 24 and 32 blocks, 128 actors, direction changes, neighbouring transparent and opaque blocks, and the 48,000 WebGL, 12,000 CPU and 4,096 reduced memory face limits. At 192 bytes per face the largest vertex allocation is 9,216,000 bytes. This is only the vertex buffer. Images, textures and frame data also use memory.
- Both editions drew textured pixels with the real CPU renderer in a portrait software canvas. The dashboard tests run the shipped UI in a simulated DOM with delayed responses, failed requests, damaged models, missing textures, failed image decoding, corrupt resource bundles, a failed shader, a lost context and allocation errors. Injected WebGL failures exercise the switch to CPU. A close cancels polling and a late frame cannot replace a newly opened view.
- This host lacks the Chromium browser binary. Real mobile GPU performance, live server terrain and network delays were not measured.

## Other release checks

- 459 of 471 native Node tests passed in the build environment. Unix socket creation failed with EPERM in twelve worker and broker tests. All 471 passed using the test-only loopback TCP fixture. Production and upgrade preflight continue to use native sockets.
- Twenty-seven in-place upgrade tests cover 4.22, 4.21, 4.20, 4.19, 4.18, 4.17, 4.16, 4.15, 4.14, 4.13, 4.12, 4.11, 4.10, 4.9, 4.8, 4.7, 4.6, 4.5, older timer imports, service permission checks, data preservation and rollback. Nine backup and maintenance tests cover temporary accounts, real GPG encryption and decryption, simulated systemd operations and migration.
- Regression tests exercise Bedrock disconnect recovery, Java and Bedrock menus, sneaking, online timers and maintenance retries. The package checks cover JavaScript, Python and Bash syntax, an authenticated HTTPS dashboard, ZIP contents and a local Git commit.

## Test the installed copy on Ubuntu

```bash
cd ~/donut-manager
export PATH="$PWD/.runtime/node/bin:$PATH"
node --test
node --test tests/view-autofix.test.js tests/range49.test.js
node --test tests/maintenance.test.js
python3 -B tests/vps-maintenance.py
python3 -B tests/vps-app.py
node scripts/bench-view.cjs
node scripts/check-java-menu.js
node scripts/check-bedrock.js
```

A development host without Unix socket support can run the alternate transport suite with `node --require ./scripts/loopback-fixture.cjs --test`.

## Live checks

Reload the dashboard after upgrading. On an authorized server, open a dense area at 16 chunks and watch for a visible scene and AutoFix status. Change range, rotate the camera and close the viewer. At a simpler location, the viewer should return to the selected range without changing the bot settings.

On an authorized server, start one Bedrock bot, leave Player view closed for two minutes, then open it. Check received chunks, sent distance, the last disconnect and any AutoFix events. A server can still close the session. A transport code or last packet is a diagnostic clue and does not prove the cause.

Open Player view for both online editions, compare nearby terrain with the game and verify a block change, a teleport, rotation and a rejoin. Compare the first frame and texture timings on the actual device. Preview is a generated approximation while the official assets are loading or missing. The two-second target depends on chunk arrival, the cache, browser and network.

On an authorized test server save a direct home and mark the correct AFK spot. Test once with an explicit reply and once with no notice or command response at all. Let the bot reconnect and let the server reject a home request with a maintenance message. Check that the bot stays connected and the card counts down to another request. Allow the teleport, confirm the actual destination and check that retries cease. Stop a second bot during its countdown and verify that it stays stopped. Compare the online timer before and after a disconnect.

The local tests did not use real Microsoft accounts, a live DonutSMP maintenance event, Minecraft codecs, a VPN provider, a physical browser, GitHub publishing or a running VPS. The installed codec checks and native socket tests run before the upgrade copies new files.

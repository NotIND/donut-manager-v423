# Donut Manager 4.23

Use [INSTALL_4.23.txt](INSTALL_4.23.txt) for Termux, publishing a clean public GitHub repository, Ubuntu upgrades, encrypted backups, migration and automatic startup. For an upgrade from 4.4, leave the old workers running until the upgrade tool captures their online counters.

## Additional VPN workers

Skip this step if the 4.21 VPN helpers are installed. Otherwise, install
the helpers once after the
application upgrade. The helpers live outside the application and require
administrator access. Keep the existing VPN profiles and services running.

```bash
sudo -n bash "$HOME/donut-manager/scripts/enable-vpn-workers.sh"
```

If Ubuntu refuses this command, a VPS administrator must run the helper
installer. The application update, the original five slots and the
Bedrock receive changes work independently. Fresh 4.23 VPS installs
already include the helpers.

Reload VPN configuration and choose + Add VPN worker. Upload that slot's
trusted OpenVPN profile and credentials, then press Connect. Wait for its
route check. Assign stopped accounts using Save slot. The new worker is
enabled at boot on connection. Adding an empty slot leaves other workers
alone. Up to 32 independent workers are supported, with up to five saved
profiles per worker. Each uses its own network namespace. Use only services
and endpoints you have permission to use. Moving an account to a different
worker may require marking the correct AFK spot again.

## Automatic respawn

Java and Bedrock automatically request respawn when the bot dies. No toggle
is needed. Other players' death messages do not trigger it. The bot waits for
the server to confirm a return to play. A stalled respawn triggers a reconnect
after about 45 seconds. This cannot override a server that forbids respawns.

At the marked or learned AFK spot, the bot skips the home command. Away from
it, recovery waits 30 seconds and checks the spot again. The intervals after
a failed command remain 60 seconds, 120 seconds, 4, 8, 16 and 30 minutes,
then 30 minutes repeatedly. An existing longer countdown survives another
death. Stop cancels recovery. The online timer continues through respawn.

Use Auto recovery & reconnect to save the correct direct home command on
each profile. At the actual farm, press Mark AFK spot once. Without a known
spot, the bot cannot reliably tell whether a respawn is at the farm and may
try the saved destination. A blank or unrelated command never runs as a
post-death action. A menu still requires your choice.

## Head direction and distance checks

The saved yaw and pitch stay with each profile. Use Straight once if you
want a level view. After a teleport, the manager checks the live heading
at about 0.35, 1.2 and 3.5 seconds and then during regular health checks.
It also listens for late rotation changes. Clear saved direction releases
the angle and cancels pending corrections. A landing returns a dragged
preview to the bot when a saved angle is active.

Java waits for the usual movement update. If the local head turned but
a matching movement packet was missing, it can submit one look-only packet.
Bedrock acknowledges a teleport at the position supplied by the server
and restores the saved heading through the normal 20 Hz input. Neither
edition sends an extra /home or clicks a menu to correct an angle.

Open Player view and press **Straight** to level the bot's head without changing its horizontal direction. Use left and right to turn 15 degrees and up and down to tilt 10 degrees. Keyboard arrows work with the viewer focused. Changes are saved per profile and reapplied on spawn and teleport. Dragging moves only the preview camera. **Reset camera** follows the bot. **Clear saved direction** releases the saved angle. A server can still override a turn.

Save 32 under Requested render distance (chunks) and press Apply for each existing bot. New profiles default to 32. The upgrade keeps existing settings. The Java client or Bedrock client requests the saved radius when the viewer is closed. A 32-chunk request covers up to 512 blocks in each direction. The profile shows the request, any radius the server reports, the number of columns available at player height and the farthest such column within the requested square. The client checks the local setting every five seconds and samples columns every 15 seconds. A missing request is retried with a cooldown. A lower server report alone never triggers repeated requests. Queued and RakNet indicate local progress. Java client indicates an observed settings write. Check Farthest after the server has sent terrain. A single distant column does not mean the entire area has loaded. Simulation distance is a separate server setting that controls ticking. A larger view cannot force a server to run more farm chunks.

The Bedrock input counter measures locally queued packets. The target is
20 inputs per second while alive, connected and standing at a valid position.
Death, riding or waiting for a position after a world switch can pause
the clock. The chunk radius does not change the input rate.

In dense scenes the renderer reserves space for distant surfaces. Terrain outside the detailed foreground is approximate. The viewer retries missing advertised sections up to twice while active and retains a small set of out-of-order teleport columns. Server limits, undisclosed blocks and missing textures can still produce incomplete views.

## Bedrock chat and menus

Common death notices for other players are counted separately from chat history. The client still receives those packets. This reduces local processing, preserves the profile's own death alerts and leaves menu packets and direct messages available. Commands, chat and menu interactions flush in order. A detected transport failure reconnects the affected profile and leaves delivery uncertain. Check the result before resending anything sensitive.

The Bedrock monitor checks for outgoing batches that stop draining even when public messages continue. It can replace a stuck client. It also tracks repeated unanswered menu commands such as /shop and /ah without repeating them. An old maintenance message expires for command checks after 150 seconds. A fresh maintenance reply still pauses menu repair. A replacement connection cannot establish whether a previous command was accepted.

After about 20 seconds without a reply, AutoFix can request the exact /settings menu once more. A second unanswered request can reconnect that profile. Open menus, a new unrelated action, maintenance, a server denial, Stop and a recent automatic reset suppress the retry. The controller never retries payments, free text or clicks. Only configured travel follows the separate home recovery policy.

## Home and command checks

Save a direct destination for each profile, for example `/home 3` if that home exists on the account. A command opening a selector requires a manual choice. An ordinary login starts the same verification process used for maintenance. It watches for teleport feedback, cooldowns, cancellations, random-location searches, invalid homes, menu replies and the local player's forced position updates. Ordinary walking and other players' packets cannot confirm a home. Avoid running two different recovery systems on one account.

The Bedrock client uses a distinct command request ID per submission, observes matching replies and acknowledges dimension transitions. It monitors home, warp and settings requests independently of the public chat feed. Two or more unresolved requests in two minutes, spaced at least four seconds apart and unanswered for at least 20 seconds, can trigger a fresh connection for that account. This is a heuristic. An intentionally silent server can trigger it too. Command-triggered resets have a five-minute cooldown and are suppressed during recent maintenance replies and open menus. Silent automatic home recovery has a separate 15-minute reset cooldown. Other bots keep their sessions. The usual saved recovery runs after rejoining. A fresh connection cannot grant missing permissions or create a nonexistent destination.

## Player view up to 32 chunks

Player view separates the floor from overhead blocks in the distant mesh, checks deeper ground below high Java farms and isolates unloading columns. The near and far meshes meet along a square boundary. The column counter covers the selected square, including the centre. A circular server view may leave the corners unavailable. The percentage of known nearby cells is independent of that counter.

Bedrock prioritizes early terrain around an announced destination for up to 30 seconds. For long distances the announced destination and packed altitude reserve each allow 32 MiB, with up to 8 MiB for early subchunk replies. At 16 chunks and below these limits are 8, 8 and 2 MiB. Unannounced destinations still use 2 MiB. Mixed inline and advertised sections can load together during an active view. Partial columns retain complete sections. The material loader recognizes more Bedrock aliases and recovers missing textures when a usable pack arrives. Alternative vanilla materials approximate the original model.

On either edition, select **24 chunks** to request 384 blocks. The 24-block local view is separate. The server report is a radius in chunks. A server report of 24 chunks does not establish that all 384 blocks have arrived. Check the column count and sampled distance. The detailed model distance can be shorter in busy scenes.

Both editions start with a small preview. The default wide view uses detailed geometry up to 32 blocks away and a sampled height field for more distant terrain. Distant floor and ceiling samples are spaced 8 blocks apart through 16 chunks, 12 blocks apart at 24 chunks and 16 blocks apart at 32 chunks. A second pass checks every depth for exposed walls at eye level, with wider spacing along a wall at longer distances. The viewer skips hidden back faces of solid cubes to fit more nearby geometry. Their textures come from the same palette. This can miss small structures, caves and overhangs. The viewer reports the requested distance and sampled extent separately. Unknown distant land stays empty. Bedrock retains a bounded set of distant columns and discards them on a world change. Wide viewing may temporarily increase the requested terrain distance to 32 chunks. The saved value is restored after the viewer stops polling. Server limits and Bedrock protection may reduce coverage.

## Player view AutoFix

The Java and Bedrock viewer now measures the exposed block faces and nearby entities before allocating the vertex buffer. If a scene is too dense, it draws the closest complete distance bands with their normal textures. The visible distance can drop below 16 blocks. It is recalculated on each update. The selected range remains unchanged and the picture expands automatically once there is room. The percentage loaded measures terrain received in the requested sample.

- A graphics allocation failure retries the frame with a lower vertex limit. An unavailable or lost WebGL context can switch to CPU rendering. Reopen the viewer to try GPU rendering again.
- If a model, image or texture bundle fails, the viewer can show a fallback while waiting for a fresh pack. Failed decodes and broken bundles are retried after 20 seconds.
- A failed wide request falls back to a 16-block request for ten seconds. Repeated errors use a temporary terrain preview and retries between half a second and eight seconds apart. Closing the view cancels the request and invalidates late results.

This recovery is automatic and runs separately from bot connection recovery. It only retries read-only viewer requests. It never resends chat, clicks a menu, changes saved game settings or disconnects a working bot. Server outages, unsupported resources, missing terrain and devices with no usable drawing context can still prevent a live view.

## Bedrock AutoFix

Every supported Bedrock profile uses automatic stationary input.
This includes older profiles previously set to Off or Auto. Hold sneak
remains a separate choice. The dashboard shows the measured rate.
On a peer close with recent incoming packets, at least 30 answered
latency requests and sustained player input, the next connection uses
a shared 50 ms queue. Only the affected profile changes. Look for
"shared 50 ms queue" on its card after retry. Manual commands, menus
and teleport confirmations still flush immediately. The saved radius,
account, route and AFK mark stay unchanged. A short failure on this
schedule restores the previous timing for the rest of this run.

Check Activity after five minutes online. The close counter now keeps
counting past six while the delay remains capped at 30 seconds. Five
minutes of healthy traffic clears the counter. A successful handoff
only means the local RakNet adapter accepted the batch. The tick field
can come from player metadata. It cannot measure how many inputs were
received. Save the latest Last disconnect text and its time if it recurs.

The client checks support beneath the player's footprint after teleport.
It only resumes floor contact after an airborne update when a loaded
block actually supports the player. Numbered dimension loading screens
are confirmed once for the active ID after arrival. A pending kick can
supply its server message before a native close clears the listeners.

4.23 keeps the saved Bedrock radius on short sessions, busy farm traffic
and reconnects, including those with 4.20 retry history. Keeping 32 saved
means the manager requests at least 32, even with a smaller viewer.
The server chooses what to send and which chunks to simulate. If the
client requests 32 and the server reports 13, the manager keeps 32.
Applying a lower distance manually still works.

4.22 removed the synchronous catch-up that 4.21 started when 32,768
packets accumulated or one waited 150 ms. After spawn, each Bedrock
client yields between short slices, even inside a very large batch.
The decoder handles latency challenges promptly. Other gameplay updates
stay in arrival order. Only a final disconnect can end a pending queue.

Incoming estimates the rate processed from game batches. Lightweight
counts effects and remote actor updates that avoid a full decode. No
terrain, inventory, player movement, chat or menu updates are filtered.
Queue shows waiting gameplay packets and batches. Peak wait includes
time spent waiting for a batch to be read. Top tracked identifies the
most common recognized traffic type in that connection. The counters
are local and cannot prove that a server received a reply or explain
why a remote peer closed a connection.

The 4.23 Bedrock receive path has no packet count or byte cutoff. It
keeps a cursor on a busy batch instead of copying every remaining update
into the decoder queue. Fast block updates counts ordinary UpdateBlock
records processed directly. Terrain still changes in order. Special
layouts or extra listeners use the full decoder. A sustained overload
can still exhaust VPS memory. Queued batches and Peak wait show pressure.
The server controls actual view and simulation distances.

Java now replies once to each keepalive using its exact ID. A 30-second
gap between keepalive requests no longer closes an otherwise busy client.
The existing 90-second silence check and broken-connection detection
still apply. Keepalive writes counts local replies and requests, and
Stream yields counts times the Java decoder made time for other clients.
Java 1.21.11 avoids extra block reads when a block changes state within
the same type. A type change still uses normal Mineflayer handling.
Background VPN checks now run asynchronously. Fresh connections still
validate the approved route before dialing.

After upgrading, refresh the dashboard and check Activity. A server
kick, network outage, or remote peer closure can still disconnect a bot.
The manager retains automatic reconnect and the saved 32-chunk request.

The top banner follows the current retry and clears after recovery.
Open Activity and Last disconnect for details. Outgoing batches count
local handoffs. A reported tick is a matching server-side tick observation,
not a receipt for each packet. If the connection keeps closing, compare
two entries for the same bot and check the server log for a kick reason.

RakNet code 21 means the peer closed the connection. The transport code
does not explain why. Server kick messages keep their own reason. The
manager preserves reply order. The shared queue has a 50 ms timer and a
flush after 16 entries. A profile without sustained input can use the
earlier 10 ms grouping instead. Last disconnect can include
the number of locally submitted latency replies and server requests.
These counts do not confirm delivery.

For an unexplained peer close after 30 seconds and before five minutes,
the affected profile keeps its own retry history. Its first diagnostic
retry can send a single loading-complete acknowledgement. Further peer
closes increase the wait through 5, 10, 15, 20, 25 and 30 seconds, then
30 seconds until stopped. Five minutes online with recent incoming data
clears this history. Code 21 alone leaves the view distance unchanged.
The short-session and viewer rules still apply independently. This does
not prevent a server shutdown or override a kick.

With 32 saved, Bedrock can fetch missing sections from advertised request-mode columns after 15 seconds of stable play even with the viewer closed. It observes the reported radius and limits background batches to 12 sections per half second. The outer 17–32 chunk band retains packed terrain near player height with a separate 96 MiB data budget. Background requests pause during pending home recovery or passive mode. An empty column alone does not trigger requests. The active viewer can request batches at 160 ms intervals. A join suppresses duplicate radius requests.

When a Bedrock connection closes without an explicit server reason within 30 seconds of spawn, the bot reconnects with a fresh client. On the first retry it can send one loading-complete acknowledgement after both spawn and start-game arrive and the codec can encode it. The client keeps its saved request on every retry.

A close within 15 seconds of an optional terrain request, a matching protocol violation or a local terrain send error can put that bot into passive view. This avoids additional viewer requests until a manual Stop and Start. On servers that send only requested sections, parts of the picture may remain empty. A timing correlation does not identify the server's reason. The card and Activity show the recovery action. Short silent closes share one retry chain with delays of 5, 10, 15, 20, 25 and then 30 seconds. Each profile keeps its own state across automatic reconnects and worker restarts.

AutoFix follows these bounded rules. It cannot repair server outages, expired sign-ins or access restrictions. If disconnects persist, check the card's last disconnect and the nearby AutoFix events.

## Player view

Open Player view on an online Java or Bedrock profile. Drag to look around and reset to follow the bot. The first request covers a 16-block radius. The viewer then requests the selected distance of up to 32 chunks (512 blocks in each direction). The dashboard shows the first frame time, how much of the surrounding area has loaded, and whether any textures are approximations. This viewer does not control player movement.

Bedrock tracks nearby network sections and block updates, using normal subchunk requests for request-mode terrain. Both editions render with Java vanilla resources. Bedrock maps block states to Java 1.21.11 resources. The dashboard downloads the official matching client archive on the host and caches it in data/viewer-assets. No game textures are included in the release. Until it is ready you may see a labelled generated preview. Custom packs, unknown runtime IDs, block entity details, some animations, liquids and lighting can differ or be absent. Offline players and missing server chunks cannot be rendered. The two-second first-frame target depends on terrain delivery, cache, device and network.

Run `node scripts/bench-view.cjs` using Node 24 to benchmark a generated scene with the dashboard HTTP handler and CPU rasterizer. Use `bash scripts/upgrade-vps.sh` from a separate clone on your VPS. The in-place upgrade uses the existing restart permission and leaves automatic startup settings as they were. Use the separate encrypted export for migration.

## Three layers of maintenance recovery

In **Account profiles → Auto recovery & reconnect**, save a command that takes the bot directly to its destination. For example, use `/home farm` if the home is named farm. A command that opens a GUI still requires manual selection. Clearing the saved command disables home recovery.

If the bot is already at random spawn, use **Check home now** after saving
the command. Only press **Mark AFK spot** when you can confirm the bot is at
the correct farm. Marking at random spawn would teach the wrong location.
Clear mark or Clear learned spot removes an incorrect target. Check home
now starts a fresh check without waiting for another disconnect.

1. Save the direct home command and mark the correct farm on each profile.
   On 4.13 you can press Mark AFK spot before upgrading, then leave the
   profile running so the upgrader can carry the active mark forward.
   From 4.14 onward the mark survives Stop, Start and worker restarts. Changing the
   home command invalidates it. Mark the new location after moving a home.
   A mark is specific to a profile, server, destination and worker.

2. Before sending an automatic home command the manager compares the
   position with the marked or learned spot. Matching requires the same
   dimension. New marks use half-block rounding with a one-block
   horizontal tolerance and half a block vertically. Older manual marks
   use whole-block rounding with one block of tolerance in each direction.
   Replace an older mark on the correct platform for tighter vertical checks.
   At a match the bot skips the command, cancels
   retries and stays online. Check home now respects this rule too.
   A manual chat command is still sent when you request it.

3. Away from the farm, the first automatic command waits 30 seconds.
   After each unsuccessful attempt the next wait is 60 seconds, 120 seconds,
   4 minutes, 8 minutes, 16 minutes, then 30 minutes every time. These
   are intervals between commands. For example, on a continuous connection
   the first three attempts are at 0:30, 1:30 and 3:30 after spawn.
   Reopening notices never accelerate the schedule. A reconnect or worker
   restart keeps the pending wait and allows at least 30 seconds after spawn.
   Waiting for a cooldown, an open menu or a connection can delay a request.
   Reaching the saved spot or pressing Stop cancels the countdown.
   A rejected home or permission error needs attention. A different manual
   destination cancels recovery. Check home now is an explicit manual check.

Without a mark, an ordinary login may send the saved command once. If the
bot stays still with no reply or evidence of relocation, automatic repeats
pause. Silence alone does not confirm a farm. A late teleport, a random
spawn notice or a position change can restart checks. Only a specific home or warp success message
paired with a corresponding landing, or a clear already-home response,
can create a learned target after the position settles for 30 seconds.
Old automatic guesses and unconfirmed landings cannot certify arrival.
The dashboard checks the current position and dimension. If the server
does not send a position, the manager cannot verify where the bot is.
Use Mark AFK spot once per bot at the correct location. If the platform
moves, update the in-game home and use Replace AFK mark there.

If the command opens a selector, enter a direct destination instead. A
missing home or an explicit permission error needs user attention. Watch
the profile's status and countdown. Close an unrelated menu to let a
pending check continue. Home retries alone cannot end server maintenance.

The private farm-spots folder holds a digest of the rounded position and dimension for this profile and destination. The active worker journal also stores a temporary digest of an unverified stop to avoid repeating the command on a same-place reconnect. Treat the journal and backups as private. Raw coordinates are kept out of the dashboard and the journal. A silent landing alone cannot create a trusted mark. Verify the platform before marking it.

Automatic travel repeats are limited to saved `/home`, `/homes` or `/warp` commands with at most one simple destination argument. Other saved commands retain the one-shot behavior. Entering the exact saved direct command starts a fresh verification cycle. A different manual destination cancels pending home recovery. Arbitrary manual commands and GUI clicks are never replayed. Editing or clearing a destination cancels the old retry. Stop and Stop All cancel reconnection and recovery.

## Online timer

**Online this run** adds time from each successful spawn, pauses during disconnects and resumes on reconnect. A new manual Start resets the run. **Total online** is separate. Active VPS workers save both timers on disconnect, orderly shutdown and approximately every 30 seconds. A crash can lose the last partial interval. A live 4.4 upgrade seeds the run timer from the old worker's available Total online value, which can include earlier manual runs. Earlier time that 4.4 already lost cannot be reconstructed.

## Operating notes

Connection attempts use the original 5, 10, 15, 20, 25 and then 30 second delays until stopped. An ordinary successful spawn resets the connection delay. Bedrock AutoFix carries the delay across short, unexplained post-spawn failures. VPN workers wait for the selected route. A changed destination, unavailable authentication, missing VPN, unsupported server messages or incompatible protocol may need attention. Bedrock stationary input is automatic. Hold sneak remains optional. Use automated clients only where permitted.

The upgrade supports standard 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 4.15, 4.16, 4.17, 4.18, 4.19, 4.20, 4.21 and 4.22 VPS installations with matching dependencies. It retains account data and takes a private local snapshot. Store snapshots and encrypted exports outside GitHub. No personal credentials are included. See [TESTING.md](TESTING.md) for verification and limitations.

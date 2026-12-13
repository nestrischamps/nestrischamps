# Live Event Networking

Running a local NESTrisChamps server at a tournament venue involves a few networking pitfalls. Using your own dedicated router avoids most of them.

## Why Bring Your Own Router

- **Network isolation**: In private/LAN mode (`IS_PUBLIC_SERVER=false`), there is no OAuth login — anyone on the same network can open `/room/admin`, `/room/producer`, or match views and disrupt active matches. Running your own router keeps the server, capture stations, and broadcast PC on an isolated LAN that only crew can plug into.
- **Stable local traffic**: High-bitrate capture and renderer WebSocket traffic stays inside your local switch/router instead of competing with public venue traffic or venue Wi-Fi.

## Check With the Venue Ahead of Time

- Many convention centers, hotels, and universities block personal routers, NAT devices, or local servers on the venue LAN (via port security, rogue-DHCP detection, or client isolation).
- Contact venue IT before the event to check whether plugging a router into their drop is allowed, and ask for an exception, dedicated Ethernet port, or MAC allowlisting if needed.
- A local NESTrisChamps server only needs internet uplink if you are streaming out to Twitch/YouTube, importing player CSVs from Google Sheets, or pulling updates. Local capture and rendering work completely offline.

## Router Setup Checklist

- **Wire the stations**: Connect the NESTrisChamps server, capture stations, and broadcast PC with Ethernet cables (place the router near the broadcast station, and add an unmanaged gigabit switch if you need more LAN ports).
- **Reserve the server IP**: Set a static DHCP reservation for the NESTrisChamps server so its IP address never changes mid-event. `nestrischamps.local` (mDNS) works on the same LAN, and a fixed IP gives a reliable fallback.
- **Disable router Wi-Fi**: Turn off the router's Wi-Fi AP unless you specifically need it. This avoids RF congestion and prevents attendees from joining the tournament LAN.
- **Venue Wi-Fi uplink (when no Ethernet drop is available)**: Use a travel router with Wi-Fi repeater/WISP uplink mode to bridge internet access onto your wired tournament LAN. Some routers also let you reassign the WAN port as an extra LAN port when wired WAN is unused.
- **Test beforehand**: Update router firmware and test the full wired setup with every station connected before event day.

## Example Topologies

### 4-Player Single Stream

![4-player single-stream network topology](../public/docs/event_network_4p.svg)

If you capture players with individual USB capture cards and webcams instead of a 2x2 multiviewer, split them across two capture laptops (2 players each), plug capture cards and webcams into separate USB hubs/controllers, and run a separate browser profile per player (see [Multiviewer Capture](./multiviewer_capture.md)).

### 8-Player Dual Stream (Two Rooms on One Server)

![8-player dual-stream network topology](../public/docs/event_network_8p.svg)

A single local server can drive multiple independent broadcast rooms at the same time:

- Local mode comes with pre-seeded room logins (`player1`, `player2`, ...) and matching view secrets (`PLAYER1`, `PLAYER2`, ...).
- Stream 1 logs into `/room/admin` as `player1`, points its producers at `/room/u/player1/producer`, and opens `/view/ctwc23/PLAYER1` in OBS.
- Stream 2 does the same with `player2` and `PLAYER2`.
- Commentators can either watch an HDMI mirror from their broadcast PC or open the stream's renderer URL directly on a wired laptop.

## See Also

- [Raspberry Pi Local Server](../setup/local_rpi/readme.md)
- [Self-Hosting Guide](./self_hosting.md)
- [Local Event Users](./event_users.md)
- [Multiviewer Capture](./multiviewer_capture.md)

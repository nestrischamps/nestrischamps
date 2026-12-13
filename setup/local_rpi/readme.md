# Raspberry Pi Local Server Setup

These instructions cover setting up a Raspberry Pi as a dedicated LAN NESTrisChamps server for local events. Commands on your client machine assume macOS or Linux.

For router isolation and venue network planning, see [Live Event Networking](../../docs/live_event_networking.md).

## Preparing the SD Card

1. Get a microSD card (`>= 32 GB`) and flash Raspberry Pi OS using [Raspberry Pi Imager](https://www.raspberrypi.com/software/).
2. In OS Customisation before writing the image:
   - Set hostname to `nestrischamps` (reachable on the LAN as `nestrischamps.local`).
   - Enable SSH with password authentication.
   - Set a username and password.
   - Leave Wi-Fi unconfigured if using a wired Ethernet connection (recommended for tournaments).

## Installing NESTrisChamps

1. Connect the Raspberry Pi and your computer to the same router over Ethernet, then power on the Pi.
2. SSH into the Pi:

   ```bash
   ssh <username>@nestrischamps.local
   ```

3. Run the setup script ([setup.sh](./setup.sh)):

   ```bash
   bash -c "$(curl -fsSL https://raw.githubusercontent.com/nestrischamps/nestrischamps/main/setup/local_rpi/setup.sh)"
   ```

   This installs Node.js 24, PostgreSQL, PeerJS, coTURN, generates a self-signed TLS certificate for `<hostname>.local`, sets up systemd services, and redirects port `443` to `5443` via `nftables`.

4. Copy the SPKI `FINGERPRINT` printed at the end of the script — you will need it when launching OBS.

## Testing & Launching OBS

1. Open `https://nestrischamps.local/` in a browser and accept the self-signed certificate warning.
2. Launch OBS from the command line so its Browser Sources trust the self-signed certificate:

   ```bash
   obs --ignore-certificate-errors-spki-list=<FINGERPRINT>
   ```

## Load Testing (Optional)

You can stress-test the server using [scripts/load_test_ntc_server.js](../../scripts/load_test_ntc_server.js), which simulates 32 concurrent players (4 worker processes sending 8 streams each):

1. Open 4 browser windows pointing at `battleroyale` views for `PLAYER1` through `PLAYER4` (e.g. `https://nestrischamps.local/view/battleroyale/PLAYER1?bg=0`).
2. From another computer on the same LAN with Node.js installed and this repo checked out (`npm install`), run:

   ```bash
   cd scripts
   node --dns-result-order=ipv4first load_test_ntc_server.js nestrischamps.local
   ```

   Note that `load_test_ntc_server.js` connects over `ws://`, so target the server's non-TLS port if your setup only serves `wss://`.

3. Monitor CPU/memory on the Pi with `htop`, and check GPU/CPU temperatures with:

   ```bash
   vcgencmd measure_temp
   cat /sys/class/thermal/thermal_zone0/temp
   ```

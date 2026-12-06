# EverDrive N8 Pro & GymP2 Direct Capture

NestrisChamps supports capturing game frames directly from an **EverDrive N8 Pro** over USB or from a **GymP2** controller-port dongle over USB or Bluetooth using the Web Serial API, avoiding the need for a capture card or OCR calibration.

---

## Requirements

- **Hardware (choose one)**:
  - **EverDrive N8 Pro** connected to your computer via USB:
    - OS 25.x+ (`VID 0x38df`, `PID 0x0017`, supports automatic USB ROM upload & launch)
    - Legacy OS `<= 2.15` (`VID 0x0483`, `PID 0x5740`, manual SD copy required)
  - **GymP2 (USB)**: ESP32 dongle (CH340 USB-serial, VID `0x1a86`, PID `0x7523`, opened at `460800` baud) wired to NES controller port 2.
  - **GymP2 (Bluetooth)**: GymP2 ESP32 dongle paired with your computer over Bluetooth Classic Serial Port Profile (SPP UUID `00001101-0000-1000-8000-00805f9b34fb`).
- **Browser**: A Chromium-based browser with Web Serial support (`'serial' in navigator`, e.g. Chrome or Edge).
- **Mode**: Single-player capture only (multiviewer mode does not use direct serial capture).
- **ROM**: A clean NTSC NES Tetris ROM (`Tetris (U) [!].nes`), which NestrisChamps patches in-browser for EverDrive capture (or the GymP2 TetrisGYM build for GymP2).

---

## User Setup

### EverDrive N8 Pro (USB)

1. Connect the EverDrive N8 Pro to your computer via USB and leave your console on the EverDrive main menu (OS 25.x+ for USB launch), or already running an ED2NTC ROM.
2. Open the NestrisChamps producer page and select **EverDrive N8 Pro - Direct USB Capture** in **Capture Method / Device**.
3. If you haven't already provided a clean NTSC NES Tetris ROM (`Tetris (U) [!].nes`), click **Upload Vanilla Tetris ROM (.nes)**. It is saved in your browser (shared with the Web Emulator) and patched live in-browser to `TetrisGYM-v6-ed2ntc-261206.nes` using [`public/producer/ed2ntc261206.bps`](/producer/ed2ntc261206.bps). (Users on legacy EverDrive OS `<= 2.15` can click **Download TetrisGYM-v6-ed2ntc-261206.nes** to copy it to the SD card manually.)
4. Click **Connect, Push ROM & Start Capture** and grant access to the serial device when prompted. NestrisChamps uploads the ROM to `usb-games/TetrisGYM-v6-ed2ntc-261206.nes`, starts it automatically, and begins capturing. If an ED2NTC ROM is already running, you can choose **Capture immediately**.

### GymP2 (USB & Bluetooth)

NestrisChamps supports GymP2 natively—the external GymP2 Chrome extension shim is **no longer required** (disable or remove it before using native GymP2 capture so it does not rewrite port IDs).

1. Flash the GymP2 TetrisGYM ROM and the GymP2 ESP32 dongle firmware.
2. **USB**: Connect the dongle via USB, open the Producer page, and choose **GymP2 - Direct USB Capture**.
3. **Bluetooth**: Pair **GymP2** in your operating system's Bluetooth settings first, open the Producer page, and choose **GymP2 - Bluetooth Capture**.
4. Grant access to the dongle's serial port when prompted. If browser permissions are later reset or the port changes, click **Select Port** in the capture banner to reconnect.

---

## Linux Setup (Permissions & ModemManager)

On Linux, the EverDrive N8 Pro enumerates as a USB CDC serial device (typically `/dev/ttyACM0`, `38df:0017` on OS 25.x+ or `0483:5740` on legacy OS) and GymP2 USB (CH340, VID `0x1a86`, PID `0x7523`) enumerates as `/dev/ttyUSB0`, both typically owned by `root:dialout` with mode `0660`. If your user lacks permission to open the device, Chrome Web Serial will fail with `Failed to execute 'open' on 'SerialPort': Failed to open serial port.`. Additionally, `ModemManager` can probe newly attached `/dev/ttyACM*` devices with `AT` commands.

To grant immediate session access via `udev` (rules before `73-seat-late.rules` so `TAG+="uaccess"` takes effect) and tell `ModemManager` to ignore the EverDrive N8 Pro (no logout required):

```sh
printf '%s\n' \
  'SUBSYSTEM=="tty", ATTRS{idVendor}=="38df", ATTRS{idProduct}=="0017", TAG+="uaccess", ENV{ID_MM_DEVICE_IGNORE}="1"' \
  'SUBSYSTEM=="tty", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="5740", TAG+="uaccess", ENV{ID_MM_DEVICE_IGNORE}="1"' \
  | sudo tee /etc/udev/rules.d/70-everdrive.rules >/dev/null
sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=tty
```

You can also add your user to the `dialout` group (`sudo usermod -aG dialout $USER`, which takes effect on your next login) for general serial port access (including GymP2 USB `/dev/ttyUSB*`).

---

## Building or Updating the EverDrive Patch from Source

The NestrisChamps-compatible EverDrive TetrisGYM patch lives in [`kirjavascript/TetrisGYM`](https://github.com/kirjavascript/TetrisGYM) on the `ed2ntc` branch.

To rebuild or update the `.bps` file from source:

1. Clone the `ed2ntc` branch of `TetrisGYM` **outside** the `nestrischamps` repository directory (if placed inside `nestrischamps`, Node picks up NestrisChamps's root `"type": "module"` in `package.json`):
   ```sh
   git clone --branch ed2ntc https://github.com/kirjavascript/TetrisGYM.git
   cd TetrisGYM
   ```
2. Place a clean NTSC NES Tetris ROM backup saved as `clean.nes` inside the `TetrisGYM` directory and build the project to generate the `.bps` patch.
3. Copy the generated `.bps` file to `public/producer/ed2ntcYYMMDD.bps` in `nestrischamps`.
4. Update `ED2NTC_PATCH_URL` and `ED2NTC_ROM_FILENAME` in `public/producer/EDDeploy.js`.

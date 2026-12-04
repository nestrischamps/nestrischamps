# EverDrive N8 Pro Direct USB Capture

NestrisChamps supports capturing game frames directly from an **EverDrive N8 Pro** over USB using the Web Serial API, avoiding the need for a capture card or OCR calibration.

---

## Requirements

- **Hardware**: EverDrive N8 Pro connected to your computer via USB (USB VID `0x0483`, PID `0x5740`).
- **Browser**: A Chromium-based browser with Web Serial support (`'serial' in navigator`, e.g. Chrome or Edge).
- **Mode**: Single-player capture only (multiviewer mode does not use EverDrive capture).
- **ROM**: A clean NTSC NES Tetris ROM patched with the NestrisChamps-compatible TetrisGYM EverDrive patch.

---

## User Setup

1. Download the BPS patch from [`public/producer/ed2ntc251013.bps`](/producer/ed2ntc251013.bps) (available in the Producer wizard via the **Download ROM patch & setup info** link under **Capture Method / Device**).
2. Patch a clean NTSC NES Tetris ROM using [RomPatcher.js](https://www.marcrobledo.com/RomPatcher.js).
3. Copy the patched ROM onto your EverDrive N8 Pro SD card and boot it on your console.
4. Connect the EverDrive N8 Pro to your computer via USB.
5. Open the NestrisChamps producer page, select **Everdrive N8 Pro - Direct USB Capture** in **Capture Method / Device**, and grant access to the serial device when prompted.

---

## Linux Setup (Permissions & ModemManager)

On Linux, the EverDrive N8 Pro enumerates as a USB CDC serial device (typically `/dev/ttyACM0`, owned by `root:dialout` with mode `0660`). If your user lacks permission to open it, Chrome Web Serial will fail with `Failed to execute 'open' on 'SerialPort': Failed to open serial port.`. Additionally, `ModemManager` can probe newly attached `/dev/ttyACM*` devices with `AT` commands.

To grant immediate session access via `udev` and tell `ModemManager` to ignore the EverDrive N8 Pro (no logout required):

```sh
echo 'SUBSYSTEM=="tty", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="5740", MODE="0660", GROUP="plugdev", TAG+="uaccess", ENV{ID_MM_DEVICE_IGNORE}="1"' | sudo tee /etc/udev/rules.d/99-everdrive.rules
sudo udevadm control --reload-rules && sudo udevadm trigger /dev/ttyACM0
```

You can also add your user to the `dialout` group (`sudo usermod -aG dialout $USER`, which takes effect on your next login) for general serial port access.

---

## Building or Updating the Patch from Source

The NestrisChamps-compatible EverDrive TetrisGYM patch lives in [`kirjavascript/TetrisGYM`](https://github.com/kirjavascript/TetrisGYM) on the `ed2ntc` branch. The currently bundled patch (`ed2ntc251013.bps`) corresponds to commit [`2ee85606e45eea749570a855fa66bcf357917917`](https://github.com/kirjavascript/TetrisGYM/tree/2ee85606e45eea749570a855fa66bcf357917917).

To rebuild or update the `.bps` file from source:

1. Clone the `ed2ntc` branch of `TetrisGYM` **outside** the `nestrischamps` repository directory (if placed inside `nestrischamps`, Node picks up NestrisChamps's root `"type": "module"` in `package.json`):
   ```sh
   git clone --branch ed2ntc https://github.com/kirjavascript/TetrisGYM.git
   cd TetrisGYM
   ```
2. Place a clean NTSC NES Tetris ROM backup saved as `clean.nes` inside the `TetrisGYM` directory and build the project to generate `tetris.bps`.
3. Copy the generated `tetris.bps` to `public/producer/ed2ntcYYMMDD.bps` in `nestrischamps`.
4. Update the patch download link in `public/producer/components/wizard.js`.

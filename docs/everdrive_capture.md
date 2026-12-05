# EverDrive N8 Pro & GymP2 Direct Capture

NestrisChamps supports capturing game frames directly from an **EverDrive N8 Pro** over USB or from a **GymP2** controller-port dongle over USB or Bluetooth using the Web Serial API, avoiding the need for a capture card or OCR calibration.

---

## Requirements

- **Hardware (choose one)**:
  - **EverDrive N8 Pro** connected to your computer via USB (USB VID `0x0483`, PID `0x5740`).
  - **GymP2 (USB)**: ESP32 dongle (CH340 USB-serial, VID `0x1a86`, PID `0x7523`, opened at `460800` baud) wired to NES controller port 2.
  - **GymP2 (Bluetooth)**: GymP2 ESP32 dongle paired with your computer over Bluetooth Classic Serial Port Profile (SPP UUID `00001101-0000-1000-8000-00805f9b34fb`).
- **Browser**: A Chromium-based browser with Web Serial support (`'serial' in navigator`, e.g. Chrome or Edge).
- **Mode**: Single-player capture only (multiviewer mode does not use direct serial capture).
- **ROM**: A clean NTSC NES Tetris ROM patched with the NestrisChamps-compatible TetrisGYM EverDrive patch (or the GymP2 TetrisGYM build for GymP2).

---

## User Setup

### EverDrive N8 Pro (USB)

1. Download the BPS patch from [`public/producer/ed2ntc261205.bps`](/producer/ed2ntc261205.bps) (available in the Producer wizard via the **Download ROM patch & setup info** link under **Capture Method / Device**).
2. Patch a clean NTSC NES Tetris ROM using [RomPatcher.js](https://www.marcrobledo.com/RomPatcher.js).
3. Copy the patched ROM onto your EverDrive N8 Pro SD card and boot it on your console.
4. Connect the EverDrive N8 Pro to your computer via USB.
5. Open the NestrisChamps producer page, select **EverDrive N8 Pro - Direct USB Capture** in **Capture Method / Device**, and grant access to the serial device when prompted.

### GymP2 (USB & Bluetooth)

NestrisChamps supports GymP2 natively—the external GymP2 Chrome extension shim is **no longer required** (disable or remove it before using native GymP2 capture so it does not rewrite port IDs).

1. Flash the GymP2 TetrisGYM ROM and the GymP2 ESP32 dongle firmware.
2. **USB**: Connect the dongle via USB, open the Producer page, and choose **GymP2 - Direct USB Capture**.
3. **Bluetooth**: Pair **GymP2** in your operating system's Bluetooth settings first, open the Producer page, and choose **GymP2 - Bluetooth Capture**.
4. Grant access to the dongle's serial port when prompted. If browser permissions are later reset or the port changes, click **Select Port** in the capture banner to reconnect.

---

## Linux Setup (Permissions & ModemManager)

On Linux, the EverDrive N8 Pro enumerates as a USB CDC serial device (typically `/dev/ttyACM0`) and GymP2 USB (CH340, VID `0x1a86`, PID `0x7523`) enumerates as `/dev/ttyUSB0`, both typically owned by `root:dialout` with mode `0660`. If your user lacks permission to open the device, Chrome Web Serial will fail with `Failed to execute 'open' on 'SerialPort': Failed to open serial port.`. Additionally, `ModemManager` can probe newly attached `/dev/ttyACM*` devices with `AT` commands.

To grant immediate session access via `udev` and tell `ModemManager` to ignore the EverDrive N8 Pro (no logout required):

```sh
echo 'SUBSYSTEM=="tty", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="5740", MODE="0660", GROUP="plugdev", TAG+="uaccess", ENV{ID_MM_DEVICE_IGNORE}="1"' | sudo tee /etc/udev/rules.d/99-everdrive.rules
sudo udevadm control --reload-rules && sudo udevadm trigger /dev/ttyACM0
```

You can also add your user to the `dialout` group (`sudo usermod -aG dialout $USER`, which takes effect on your next login) for general serial port access (including GymP2 USB `/dev/ttyUSB*`).

---

## Building or Updating the EverDrive Patch from Source

The NestrisChamps-compatible EverDrive TetrisGYM patch lives in [`kirjavascript/TetrisGYM`](https://github.com/kirjavascript/TetrisGYM) on the `ed2ntc` branch. The currently bundled patch (`ed2ntc261205.bps`) corresponds to commit [`5f726c308d9a30c042d9949803b9406a9ad2b049`](https://github.com/timotheeg/TetrisGYM/tree/5f726c308d9a30c042d9949803b9406a9ad2b049) on `timotheeg/TetrisGYM` (pending upstream merge into `kirjavascript/TetrisGYM`).

To rebuild or update the `.bps` file from source:

1. Clone the `ed2ntc` branch of `TetrisGYM` **outside** the `nestrischamps` repository directory (if placed inside `nestrischamps`, Node picks up NestrisChamps's root `"type": "module"` in `package.json`):
   ```sh
   git clone --branch ed2ntc https://github.com/kirjavascript/TetrisGYM.git
   cd TetrisGYM
   ```
2. Place a clean NTSC NES Tetris ROM backup saved as `clean.nes` inside the `TetrisGYM` directory and build the project to generate `tetris.bps`.
3. Copy the generated `tetris.bps` to `public/producer/ed2ntcYYMMDD.bps` in `nestrischamps`.
4. Update the patch download link in `public/producer/components/wizard.js`.

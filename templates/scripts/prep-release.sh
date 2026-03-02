#!/usr/bin/env bash
# Phase 0: Boot devices and verify they're ready.
# Sourced by release.sh (inherits IOS_ONLY, ANDROID_ONLY, log/info/die helpers).

# Read device config
IOS_DEVICE=$(node -e "process.stdout.write(require('../maestro-pipeline.config.js').ios.device)")
ANDROID_AVD=$(node -e "process.stdout.write(require('../maestro-pipeline.config.js').android.avd)")

log "Phase 0: Device setup"

# ── iOS simulator ──
if [ -z "$ANDROID_ONLY" ]; then
  if xcrun simctl list devices booted 2>/dev/null | grep -q "$IOS_DEVICE"; then
    info "iOS simulator already booted: $IOS_DEVICE"
  else
    info "Booting iOS simulator: $IOS_DEVICE..."
    xcrun simctl boot "$IOS_DEVICE" 2>/dev/null || true
    xcrun simctl bootstatus "$IOS_DEVICE" -b
    info "iOS simulator booted"
  fi
else
  info "Skipping iOS simulator (--android-only)"
fi

# ── Android: check capability (lazy boot — emulator started on demand) ──
HAS_ANDROID=""
ANDROID_SERIAL=""
if [ -z "$IOS_ONLY" ]; then
  if command -v emulator >/dev/null 2>&1; then
    HAS_ANDROID=1
    # If already running, capture serial now
    if adb devices 2>/dev/null | grep -q "emulator"; then
      ANDROID_SERIAL=$(adb devices | grep "emulator" | head -1 | awk '{print $1}')
      info "Android emulator already running: $ANDROID_SERIAL"
    else
      info "Android emulator will be booted on demand"
    fi
  else
    info "emulator command not found — skipping Android"
  fi
fi

# ── Helper: ensure Android emulator is booted and ready ──
ensure_android_emulator() {
  # Already running?
  if adb devices 2>/dev/null | grep -q "emulator"; then
    ANDROID_SERIAL=$(adb devices | grep "emulator" | head -1 | awk '{print $1}')
    info "Android emulator running: $ANDROID_SERIAL"
    return 0
  fi

  info "Starting Android emulator: $ANDROID_AVD..."
  nohup emulator -avd "$ANDROID_AVD" -no-snapshot -no-audio -gpu auto &>/dev/null &
  local emu_pid=$!
  disown "$emu_pid"

  info "Waiting for Android emulator to boot..."
  adb wait-for-device
  local waited=0
  while [ "$(adb shell getprop sys.boot_completed 2>/dev/null)" != "1" ]; do
    sleep 2
    waited=$((waited + 2))
    if [ "$waited" -ge 120 ]; then
      die "Android emulator failed to boot within 120s"
    fi
  done
  ANDROID_SERIAL=$(adb devices | grep "emulator" | head -1 | awk '{print $1}')
  info "Android emulator booted after ${waited}s ($ANDROID_SERIAL)"
}

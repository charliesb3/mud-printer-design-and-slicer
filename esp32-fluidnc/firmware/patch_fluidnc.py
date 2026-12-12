"""Patch FluidNC v4.1.1 before building (run from the FluidNC checkout root).

Debounce GPIO input events (Charlie, 2026-12-11): the mud printer's limit
switch wires pick up electrical noise. MudGuard counted 2,210 blips shorter
than 5 ms in a few minutes, and FluidNC turned each blip into a hard-limit
alarm. Stock poll_gpios() sends an event the first time it sees a pin change.
This version only sends it once the new level has been seen on DEBOUNCE_POLLS
polls in a row (~1 ms apart); a blip that reverts sooner is ignored. A real
switch press lasts far longer; at 1000 mm/min homing seek the delay is
about 0.05 mm.
"""
import sys
from pathlib import Path

p = Path("esp32/gpio.cpp")
s = p.read_text()
old_start = s.index("void poll_gpios() {")
old_end = s.index("\n}\n", old_start) + 3
new = '''// Debounced (mud printer patch, see esp32-fluidnc/firmware/patch_fluidnc.py)
static const uint8_t DEBOUNCE_POLLS = 3;
static gpio_mask_t   gpios_pending  = 0;
static uint8_t       gpio_pending_polls[MAX_N_GPIO + 1] = { 0 };

void poll_gpios() {
    gpio_mask_t gpios_active  = get_gpios();
    gpio_mask_t gpios_changed = (gpios_active ^ gpios_current) & gpios_interest;

    // A pin that went back to its reported level before being confirmed was a blip.
    gpios_pending &= gpios_changed;

    while (gpios_changed) {
        int     zeros    = __builtin_clzll(gpios_changed);
        int32_t gpio_num = 63 - zeros;
        auto    mask     = gpio_mask(gpio_num);
        if (!(gpios_pending & mask)) {
            gpios_pending |= mask;
            gpio_pending_polls[gpio_num] = 1;
        } else if (++gpio_pending_polls[gpio_num] >= DEBOUNCE_POLLS) {
            gpios_pending &= ~mask;
            gpio_send_event(gpio_num, gpios_active & mask);
        }
        gpios_changed &= ~mask;
    }
}
'''
if "DEBOUNCE_POLLS" in s:
    print("already patched")
    sys.exit(0)
s = s[:old_start] + new + s[old_end:]
p.write_text(s)
print("patched esp32/gpio.cpp: debounced poll_gpios")

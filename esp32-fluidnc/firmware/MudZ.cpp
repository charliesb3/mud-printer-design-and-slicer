// MudZ: manual + timed Z for the mud printer, as a FluidNC module.
//
// Drop this file into FluidNC/src/ (any FluidNC v4.x checkout) and build the
// "wifi" environment; FluidNC's build includes every .cpp under src/.
// Configure it with a `mud_z:` section in config.yaml (see ../config.yaml).
//
// Hardware: Cytron MD13S driving the 12 V ECO-WORTHY actuator.
//   pwm_pin -> MD13S PWM   (PWM LOW = both motor outputs LOW = STOP)
//   dir_pin -> MD13S DIR
//   up_pin / down_pin <- remote Z UP / Z DOWN relay contacts (hold to move)
//
// Z is OPEN-LOOP and TIME-BASED, exactly like the Pi controller it replaces
// (pi-interface/app/hardware/z.py). No position, no homing, no limits.
//
// Every Z request is DEAD-MAN. Sources:
//   "remote_up", "remote_down"  live while the remote contact is held
//   "ui"                        live while $Z/Hold keeps being refreshed
//                               (tablet heartbeat, every ~100 ms)
//   "timed"                     live until its $Z/Run time is used up
// Resolution (same rules as the Pi):
//   no live request                     -> STOP, block cleared
//   requests in two directions          -> STOP + BLOCKED until all released
//   a run longer than max_run_ms        -> STOP + BLOCKED until all released
//   machine enters Hold / Alarm         -> STOP + BLOCKED until all released
//     (REMOTE STOP is wired to FluidNC's feed_hold_pin, so it lands here)
//   machine in Alarm / Door / Critical  -> refused
//   otherwise                           -> requested direction at duty_percent
//
// Commands (all run without waiting for the motion buffer):
//   $Z/Hold=UP | DOWN    start or refresh the "ui" hold
//   $Z/Release           drop the "ui" hold
//   $Z/Run=UP,4.25       run UP for 4.25 s (timed; capped by max_run_ms)
//   $Z/Stop              drop every request, STOP
//   $Z/Duty=75           set the PWM duty in percent (only while stopped)
//   $Z/State             print [MSG:INFO: MUDZ:...] with the current state
//   $Mud/Limits          print [MSG:INFO: MUDLIM:X=0|Y1=0|Y2=1] (1 = switch open: pressed or
//                        a broken wire; read-only, for the tablet's switch display)
// Changes are also logged as [MSG:INFO: MudZ ...] lines.

#include "Config.h"
#include "Module.h"
#include "Logging.h"
#include "Settings.h"
#include "State.h"
#include "Channel.h"
#include "Machine/Axes.h"
#include "Driver/fluidnc_gpio.h"  // gpio_read: live limit pin levels
#include "Machine/Homing.h"
#include "Machine/MachineConfig.h"
#include "Protocol.h"                // limitEvent, rtResetEvent, protocol_send_event
#include "Stepping.h"
#include "MotionControl.h"       // mc_critical

#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/semphr.h>

#include <cmath>
#include <cstdlib>
#include <cstring>
#include <string>

// ---------------------------------------------------------------------------
// Limit guard (Charlie, 2026-12-11). On the trial machine FluidNC's own view of
// the X switch stopped following the pin (the tablet warned "controller's own
// view of X disagrees with the pin" even with X closed), so X homing ran
// through the switch, crept the wrong way, and raised false hard-limit alarms.
// This task samples the three switch pins every 1 ms and:
//   * while NOT homing: if FluidNC's view differs from the pin for 20 ms, it
//     re-arms that switch and sets FluidNC's view to the real pin level;
//   * during a homing approach: if a switch is open but FluidNC hasn't
//     registered it within 5 ms, it registers it (homing then stops and
//     squares normally); if an axis still moves 5 mm past an open switch it
//     resets the controller, like STOP;
//   * counts glitches: pin changes that undo themselves within 5 ms (noise).
// All changes to FluidNC's state are made on FluidNC's own protocol task (via
// events), never from this task. Counts are reported by $Mud/Limits as
// G=registered/resets/resyncs/glitches.
namespace MudGuard {
    struct Sw { pinnum_t pin; int axis; int motor; const char* name; };
    static const Sw SW[3] = { { 13, 0, 0, "X" }, { 14, 1, 0, "Y1" }, { 4, 1, 1, "Y2" } };   // must match config.yaml

    volatile uint32_t injected = 0;
    volatile uint32_t resets   = 0;
    volatile uint32_t resyncs  = 0;
    volatile uint32_t glitches = 0;
    volatile uint32_t glitchesBy[3] = { 0, 0, 0 };   // per switch: X, Y1, Y2
    volatile uint32_t released = 0;                   // motors un-held outside homing

    static uint32_t bitOf(int i) { return 1u << Machine::Axes::motor_bit(axis_t(SW[i].axis), motor_t(SW[i].motor)); }
    static bool     viewOf(int i) { return (Machine::Axes::posLimitMask | Machine::Axes::negLimitMask) & bitOf(i); }
    static void     setView(int i, bool open) {
        if (open) {
            Machine::Axes::negLimitMask |= bitOf(i);
        } else {
            Machine::Axes::negLimitMask &= ~bitOf(i);
            Machine::Axes::posLimitMask &= ~bitOf(i);
        }
        if (auto lv = Machine::Stepping::limit_var(axis_t(SW[i].axis), motor_t(SW[i].motor))) {
            *lv = open && state_is(State::Homing);
        }
    }

    // --- run on FluidNC's protocol task ---
    static void onMissedSwitch(void* arg) {          // homing approach: register a missed switch
        int i = int(reinterpret_cast<intptr_t>(arg));
        if (state_is(State::Homing) && Machine::Homing::approach() && gpio_read(SW[i].pin) && !viewOf(i)) {
            setView(i, true);
            injected = injected + 1;
            log_error("MudGuard: " << SW[i].name << " switch open but the controller missed it; registered it");
            Machine::Homing::limitReached();
        }
    }
    static const ArgEvent missedSwitchEvent { onMissedSwitch };

    // not homing, limit switches on: a switch opened and the controller missed it
    static void onMissedHardLimit(void* arg) {
        int i = int(reinterpret_cast<intptr_t>(arg));
        if (!(state_is(State::Cycle) || state_is(State::Jog) || state_is(State::Idle) || state_is(State::Hold))) return;
        if (!gpio_read(SW[i].pin) || viewOf(i)) return;
        setView(i, true);
        injected = injected + 1;
        log_error("MudGuard: " << SW[i].name << " switch opened but the controller missed it; hard limit");
        mc_critical(ExecAlarm::HardLimit);
    }
    static const ArgEvent missedHardLimitEvent { onMissedHardLimit };

    static bool hardLimitsOn(int i) {
        auto ax = config->_axes->_axis[SW[i].axis];
        auto mo = ax ? ax->_motors[SW[i].motor] : nullptr;
        return mo && mo->_hardLimits;
    }

    static void onResync(void* arg) {                // not homing: make the view match the pin
        int i = int(reinterpret_cast<intptr_t>(arg));
        if (state_is(State::Homing)) return;
        auto ax = config->_axes->_axis[SW[i].axis];
        if (ax && ax->_motors[SW[i].motor]) {
            ax->_motors[SW[i].motor]->rearmSwitches();
        }
        bool open = gpio_read(SW[i].pin);
        if (viewOf(i) != open) {
            setView(i, open);
            resyncs = resyncs + 1;
            log_warn("MudGuard: controller's view of " << SW[i].name << " was stale; re-synced to " << (open ? "open" : "closed"));
        }
    }
    static const ArgEvent resyncEvent { onResync };

    static void task(void*) {
        uint32_t openSince[3]  = { 0, 0, 0 };
        uint32_t differSince[3] = { 0, 0, 0 };
        uint32_t nextResync[3]  = { 0, 0, 0 };
        uint32_t lastChange[3] = { 0, 0, 0 };
        bool     last[3]       = { false, false, false };
        bool     asked[3]      = { false, false, false };
        int32_t  stepsAt[3]    = { 0, 0, 0 };
        bool     tripped       = false;
        for (int i = 0; i < 3; i++) last[i] = gpio_read(SW[i].pin);
        while (true) {
            vTaskDelay(1);
            uint32_t t       = xTaskGetTickCount() * portTICK_PERIOD_MS;
            bool     homing  = state_is(State::Homing);
            bool     approach = homing && Machine::Homing::approach();
            if (!homing) {
                tripped = false;
                // Outside homing, never leave a single motor "held" at its switch.
                // FluidNC holds a motor whose switch opens while hard limits are on
                // and only $X releases it (and then only if hard limits are still
                // on, and only motor 0). On the squared Y axis that left Y1 stuck
                // while Y2 jogged, racking the gantry (Charlie, 2026-12-11). A hard
                // limit already stops the whole machine with an alarm, so holding
                // one motor adds nothing but the racking risk.
                for (int i = 0; i < 3; i++) {
                    auto lv = Machine::Stepping::limit_var(axis_t(SW[i].axis), motor_t(SW[i].motor));
                    if (lv && *lv) {
                        *lv = false;
                        released = released + 1;
                    }
                }
            }
            for (int i = 0; i < 3; i++) {
                bool open = gpio_read(SW[i].pin);
                if (open != last[i]) {                       // glitch = a change undone within 5 ms
                    if (t - lastChange[i] < 5) {
                        glitches      = glitches + 1;
                        glitchesBy[i] = glitchesBy[i] + 1;
                    }
                    lastChange[i] = t;
                    last[i]       = open;
                }
                // view vs pin, outside homing
                if (!homing && viewOf(i) != open && t - lastChange[i] >= 20) {
                    if (differSince[i] == 0) differSince[i] = t ? t : 1;
                    if (t - differSince[i] >= 20 && int32_t(t - nextResync[i]) >= 0) {
                        protocol_send_event(&resyncEvent, reinterpret_cast<void*>(intptr_t(i)));
                        nextResync[i] = t + 200;             // at most one request per ~200 ms
                    }
                } else {
                    differSince[i] = 0;
                }
                if (!open) {
                    openSince[i] = 0;
                    asked[i]     = false;
                    continue;
                }
                if (openSince[i] == 0) {
                    openSince[i] = t ? t : 1;
                    stepsAt[i]   = Machine::Stepping::getSteps(axis_t(SW[i].axis));
                }
                if (!homing) {
                    // jog / print / idle with switches on: same 5 ms backstop as homing
                    if (!viewOf(i) && !asked[i] && t - openSince[i] >= 15 && hardLimitsOn(i)) {
                        asked[i] = true;
                        protocol_send_event(&missedHardLimitEvent, reinterpret_cast<void*>(intptr_t(i)));
                    }
                    continue;
                }
                if (!approach) continue;
                if (!viewOf(i) && !asked[i] && t - openSince[i] >= 15) {
                    asked[i] = true;
                    protocol_send_event(&missedSwitchEvent, reinterpret_cast<void*>(intptr_t(i)));
                }
                auto  ax    = config->_axes->_axis[SW[i].axis];
                float spmm  = ax ? ax->_stepsPerMm : 25.0f;
                float moved = fabsf(float(Machine::Stepping::getSteps(axis_t(SW[i].axis)) - stepsAt[i])) / spmm;
                // Steps are counted per AXIS, not per motor: while squaring Y, Y2 keeps
                // moving after Y1's switch opens, so the Y count keeps rising even though
                // Y1's motor is held. Only call it an overrun if the controller has NOT
                // registered this switch / is not holding this motor (2026-12-11: the
                // guard reset a good Y squaring run with ALARM:6).
                auto  lv   = Machine::Stepping::limit_var(axis_t(SW[i].axis), motor_t(SW[i].motor));
                bool  dual = ax && ax->_motors[1] != nullptr;   // squared axis (Y)
                bool  held = dual && (viewOf(i) || (lv && *lv));
                if (!tripped && !held && moved > 5.0f) {
                    tripped = true;
                    resets  = resets + 1;
                    log_error("MudGuard: " << SW[i].name << " still moving " << moved << " mm after its switch opened; resetting");
                    protocol_send_event(&rtResetEvent);
                }
            }
        }
    }

    void start() {
        static bool started = false;
        if (!started) {
            started = true;
            xTaskCreatePinnedToCore(task, "mudguard", 3072, nullptr, 3, nullptr, 1);
            log_info("MudGuard watching X:gpio.13 Y1:gpio.14 Y2:gpio.4");
        }
    }
}

namespace {
    enum Dir : int8_t { STOP = 0, UP = 1, DOWN = -1 };
    const char* dirName(int d) { return d == UP ? "UP" : d == DOWN ? "DOWN" : "STOP"; }

    enum Src { REMOTE_UP = 0, REMOTE_DOWN, UI, TIMED, N_SRC };
    const char* srcName[N_SRC] = { "remote_up", "remote_down", "ui", "timed" };

    uint32_t now_ms() { return xTaskGetTickCount() * portTICK_PERIOD_MS; }
}

class MudZ : public ConfigurableModule {
    // config
    Pin      _pwm_pin;
    Pin      _dir_pin;
    Pin      _up_pin;
    Pin      _down_pin;
    uint32_t _pwm_hz           = 1000;
    float    _duty_percent     = 75.0f;
    float    _max_duty_percent = 100.0f;
    uint32_t _timeout_ms       = 400;
    uint32_t _max_run_ms       = 30000;

    // state (guarded by _lock)
    struct Req {
        int8_t   dir     = STOP;
        uint32_t refresh = 0;  // UI: last heartbeat; TIMED: end time
    } _req[N_SRC];
    int8_t      _command   = STOP;
    uint32_t    _run_start = 0;
    std::string _blocked;
    bool        _was_stopping = true;  // boot counts as stopped

    SemaphoreHandle_t _lock = nullptr;

    struct Guard {
        SemaphoreHandle_t l;
        Guard(SemaphoreHandle_t l) : l(l) { xSemaphoreTake(l, portMAX_DELAY); }
        ~Guard() { xSemaphoreGive(l); }
    };

    void output(int8_t dir) {
        if (dir == STOP) {
            _pwm_pin.setDuty(0);  // STOP first, always
            return;
        }
        _dir_pin.write(dir == UP);
        uint32_t duty = uint32_t(std::lround(_pwm_pin.maxDuty() * (_duty_percent / 100.0f)));
        _pwm_pin.setDuty(duty);
    }

    void block(const char* why) {
        if (_blocked.empty()) {
            _blocked = why;
            log_warn("MudZ stopped: " << why << ". Release every Z button before moving Z again.");
        }
    }

    static bool refused_state() {
        return state_is(State::Alarm) || state_is(State::Critical) || state_is(State::ConfigAlarm) ||
               state_is(State::SafetyDoor) || state_is(State::Sleep) || state_is(State::Starting);
    }
    static bool hold_state() { return state_is(State::Hold) || state_is(State::Held); }

    // Called with _lock held.
    void resolve(uint32_t t) {
        // expire stale requests
        if (_req[UI].dir && (t - _req[UI].refresh) > _timeout_ms) {
            log_warn("MudZ dead-man timeout (ui: no refresh for " << (t - _req[UI].refresh) << " ms)");
            _req[UI].dir = STOP;
        }
        if (_req[TIMED].dir && int32_t(t - _req[TIMED].refresh) >= 0) {
            _req[TIMED].dir = STOP;
        }

        bool any = false, up = false, down = false;
        int8_t want = STOP;
        int    who  = -1;
        for (int s = 0; s < N_SRC; s++) {
            if (_req[s].dir) {
                any = true;
                up |= _req[s].dir == UP;
                down |= _req[s].dir == DOWN;
                if (who < 0) { want = _req[s].dir; who = s; }
            }
        }

        // entering a hold or alarm stops Z (REMOTE STOP = feed hold)
        bool stopping = hold_state() || refused_state();
        bool entering = stopping && !_was_stopping;
        _was_stopping = stopping;

        if (!any) {
            _blocked.clear();
            set(STOP, -1);
            return;
        }
        if (up && down) {
            block("contradictory Z requests (UP and DOWN together)");
        }
        if (_command && (t - _run_start) > _max_run_ms) {
            block("maximum continuous run reached");
        }
        if (entering && _command) {
            block(hold_state() ? "machine entered Hold (REMOTE STOP / feed hold)" : "machine entered Alarm");
        }
        if (_blocked.empty() && refused_state()) {
            block("machine is in Alarm or not ready");
        }
        if (!_blocked.empty()) {
            set(STOP, -1);
            return;
        }
        set(want, who);
    }

    void set(int8_t dir, int who) {
        if (dir == _command) {
            return;
        }
        output(dir);
        if (dir != STOP) {
            _run_start = now_ms();
            log_info("MudZ " << dirName(dir) << " at " << _duty_percent << "% (" << srcName[who] << ")");
        } else {
            log_info("MudZ STOP");
        }
        _command = dir;
    }

    static void task(void* arg) {
        auto self = static_cast<MudZ*>(arg);
        while (true) {
            {
                Guard g(self->_lock);
                uint32_t t = now_ms();
                self->_req[REMOTE_UP].dir   = (self->_up_pin.defined() && self->_up_pin.read()) ? UP : STOP;
                self->_req[REMOTE_DOWN].dir = (self->_down_pin.defined() && self->_down_pin.read()) ? DOWN : STOP;
                self->resolve(t);
            }
            vTaskDelay(pdMS_TO_TICKS(20));
        }
    }

    static int8_t parseDir(const char* v) {
        if (!v) return STOP;
        if (!strncasecmp(v, "UP", 2)) return UP;
        if (!strncasecmp(v, "DOWN", 4) || !strncasecmp(v, "DN", 2)) return DOWN;
        return STOP;
    }

public:
    static MudZ* instance;

    MudZ(const char* name) : ConfigurableModule(name) { instance = this; }

    void group(Configuration::HandlerBase& handler) override {
        handler.item("pwm_pin", _pwm_pin);
        handler.item("dir_pin", _dir_pin);
        handler.item("up_pin", _up_pin);
        handler.item("down_pin", _down_pin);
        handler.item("pwm_hz", _pwm_hz, 100, 20000);  // MD13S: 20 kHz max
        handler.item("duty_percent", _duty_percent, 0.0f, 100.0f);
        handler.item("max_duty_percent", _max_duty_percent, 0.0f, 100.0f);
        handler.item("timeout_ms", _timeout_ms, 100, 2000);
        handler.item("max_run_ms", _max_run_ms, 1000, 120000);
    }

    void init() override {
        MudGuard::start();   // the limit guard runs even if Z is not configured
        if (!_pwm_pin.defined() || !_dir_pin.defined()) {
            log_error("MudZ: pwm_pin and dir_pin are required; Z disabled");
            instance = nullptr;
            return;
        }
        _pwm_pin.setAttr(Pin::Attr::PWM, _pwm_hz);
        _pwm_pin.setDuty(0);
        _dir_pin.setAttr(Pin::Attr::Output);
        _dir_pin.write(false);
        if (_up_pin.defined()) _up_pin.setAttr(Pin::Attr::Input);
        if (_down_pin.defined()) _down_pin.setAttr(Pin::Attr::Input);
        if (_duty_percent > _max_duty_percent) _duty_percent = _max_duty_percent;

        _lock = xSemaphoreCreateMutex();
        xTaskCreatePinnedToCore(task, "mudz", 3072, this, 2, nullptr, 0);
        log_info("MudZ PWM:" << _pwm_pin.name() << " DIR:" << _dir_pin.name() << " Up:" << _up_pin.name()
                             << " Down:" << _down_pin.name() << " Duty:" << _duty_percent << "% Hz:" << _pwm_hz
                             << " Timeout:" << _timeout_ms << "ms MaxRun:" << _max_run_ms << "ms");
    }

    // ---- command handlers (run on the polling task) ----
    Error hold(const char* v) {
        int8_t d = parseDir(v);
        if (d == STOP) return Error::InvalidValue;
        Guard g(_lock);
        uint32_t t = now_ms();
        if (_req[UI].dir && _req[UI].dir != d) {
            block("UI reversed direction while holding");
        }
        _req[UI].dir     = d;
        _req[UI].refresh = t;
        resolve(t);
        return Error::Ok;
    }
    Error release() {
        Guard g(_lock);
        _req[UI].dir = STOP;
        resolve(now_ms());
        return Error::Ok;
    }
    Error run(const char* v) {
        int8_t d = parseDir(v);
        const char* comma = v ? strchr(v, ',') : nullptr;
        if (d == STOP || !comma) return Error::InvalidValue;
        float secs = strtof(comma + 1, nullptr);
        if (!(secs > 0.0f)) return Error::InvalidValue;
        uint32_t ms = uint32_t(secs * 1000.0f);
        if (ms > _max_run_ms) {
            log_warn("MudZ timed run " << secs << " s is longer than max_run_ms; refused");
            return Error::InvalidValue;
        }
        Guard g(_lock);
        uint32_t t = now_ms();
        _req[TIMED].dir     = d;
        _req[TIMED].refresh = t + ms;
        log_info("MudZ timed " << dirName(d) << " for " << ms << " ms");
        resolve(t);
        return Error::Ok;
    }
    Error stop() {
        Guard g(_lock);
        _req[UI].dir    = STOP;
        _req[TIMED].dir = STOP;
        // remote inputs are re-read every 20 ms; a held remote button is
        // blocked here so it cannot restart Z on its own
        if (_req[REMOTE_UP].dir || _req[REMOTE_DOWN].dir) block("stop requested");
        resolve(now_ms());
        set(STOP, -1);
        return Error::Ok;
    }
    Error duty(const char* v) {
        if (!v || !*v) return Error::InvalidValue;
        float p = strtof(v, nullptr);
        Guard g(_lock);
        if (_command != STOP) {
            log_warn("MudZ: Z is moving; release the button, then change the duty");
            return Error::IdleError;
        }
        if (p < 0.0f || p > _max_duty_percent) return Error::InvalidValue;
        _duty_percent = p;
        log_info("MudZ duty set to " << p << "%");
        return Error::Ok;
    }
    Error report(Channel& out) {
        Guard g(_lock);
        std::string s = "MUDZ:";
        s += dirName(_command);
        s += "|Duty:" + std::to_string(int(std::lround(_duty_percent)));
        s += "|Remote:";
        s += _req[REMOTE_UP].dir ? "UP" : _req[REMOTE_DOWN].dir ? "DOWN" : "-";
        if (_req[TIMED].dir) s += "|TimedLeftMs:" + std::to_string(int32_t(_req[TIMED].refresh - now_ms()));
        if (!_blocked.empty()) s += "|Blocked:" + _blocked;
        log_info_to(out, s);
        return Error::Ok;
    }
};

MudZ* MudZ::instance = nullptr;

namespace {
    ConfigurableModuleFactory::InstanceBuilder<MudZ> mudz_registration("mud_z");

    Error noZ() {
        log_error("MudZ is not configured (add a mud_z: section to config.yaml)");
        return Error::InvalidStatement;
    }
    Error cHold(const char* v, AuthenticationLevel, Channel&) { return MudZ::instance ? MudZ::instance->hold(v) : noZ(); }
    Error cRelease(const char*, AuthenticationLevel, Channel&) { return MudZ::instance ? MudZ::instance->release() : noZ(); }
    Error cRun(const char* v, AuthenticationLevel, Channel&) { return MudZ::instance ? MudZ::instance->run(v) : noZ(); }
    Error cStop(const char*, AuthenticationLevel, Channel&) { return MudZ::instance ? MudZ::instance->stop() : noZ(); }
    Error cDuty(const char* v, AuthenticationLevel, Channel&) { return MudZ::instance ? MudZ::instance->duty(v) : noZ(); }
    Error cState(const char*, AuthenticationLevel, Channel& out) { return MudZ::instance ? MudZ::instance->report(out) : noZ(); }

    // Per-switch reading (Charlie, 2026-12-11). FluidNC's own Pn: field merges
    // both Y motors into one "Y", so report each motor's switch separately.
    // X/Y1/Y2 are the LIVE pin levels, read straight from the GPIO (1 = HIGH =
    // open: pressed or a broken wire). CX/CY1/CY2 are what the controller
    // itself currently believes (its limit flags); if they disagree with the
    // pins, the controller's view is stale. Pins must match config.yaml.
    static constexpr pinnum_t PIN_X = 13, PIN_Y1 = 14, PIN_Y2 = 4;

    Error cLimits(const char*, AuthenticationLevel, Channel& out) {
        auto bits = Machine::Axes::posLimitMask | Machine::Axes::negLimitMask;
        auto ctl  = [&](int axis, int motor) { return (bits >> Machine::Axes::motor_bit(axis_t(axis), motor_t(motor))) & 1 ? "1" : "0"; };
        auto pin  = [](pinnum_t p) { return gpio_read(p) ? "1" : "0"; };
        std::string s = "MUDLIM:X=";
        s += pin(PIN_X);
        s += "|Y1=";
        s += pin(PIN_Y1);
        s += "|Y2=";
        s += pin(PIN_Y2);
        s += "|CX=";
        s += ctl(0, 0);
        s += "|CY1=";
        s += ctl(1, 0);
        s += "|CY2=";
        s += ctl(1, 1);
        s += "|G=";
        s += std::to_string(MudGuard::injected);
        s += "/";
        s += std::to_string(MudGuard::resets);
        s += "/";
        s += std::to_string(MudGuard::resyncs);
        s += "/";
        s += std::to_string(MudGuard::glitches);
        s += "|GL=";
        s += std::to_string(MudGuard::glitchesBy[0]);
        s += ",";
        s += std::to_string(MudGuard::glitchesBy[1]);
        s += ",";
        s += std::to_string(MudGuard::glitchesBy[2]);
        log_info_to(out, s);
        return Error::Ok;
    }

    // Re-arm every limit switch (2026-12-11). FluidNC stops listening to a switch
    // that fires during a homing approach and only listens again in that axis's
    // pull-off; a homing run aborted by STOP leaves it deaf until a reboot. The
    // tablet sends this before every Home & square.
    Error cRearm(const char*, AuthenticationLevel, Channel& out) {
        int n = 0;
        for (int a = 0; a < 2; a++) {
            auto ax = config->_axes->_axis[a];
            if (!ax) continue;
            for (int m = 0; m < 2; m++) {
                auto mo = ax->_motors[m];
                if (mo && mo->hasSwitches()) {
                    mo->rearmSwitches();
                    n++;
                }
            }
        }
        log_info_to(out, "MUDREARM:" << n);
        return Error::Ok;
    }

    struct RegisterCommands {
        RegisterCommands() {
            new ReportCommand("ZH", "Z/Hold", cHold, anyState);
            new ReportCommand("ZL", "Z/Release", cRelease, anyState);
            new ReportCommand("ZR", "Z/Run", cRun, anyState);
            new ReportCommand("ZS", "Z/Stop", cStop, anyState);
            new ReportCommand("ZD", "Z/Duty", cDuty, anyState);
            new ReportCommand("ZT", "Z/State", cState, anyState);
            new ReportCommand("ML", "Mud/Limits", cLimits, anyState);
            new UserCommand("MR", "Mud/Rearm", cRearm, anyState);
        }
    } register_commands __attribute__((init_priority(200)));
}


#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <ctype.h>
#include <stdint.h>
#include <errno.h>

#include "pico/stdlib.h"
#include "pico/stdio_usb.h"
#include "hardware/pwm.h"

// ============================================================
// IVI ROBOTIC ARM CONTROLLER
// Raspberry Pi Pico RP2040
// Language: C
// ============================================================

// ---------------- GPIO CONFIGURATION -----------------------

#define STEPPER1_IN1 2
#define STEPPER1_IN2 3
#define STEPPER1_IN3 4
#define STEPPER1_IN4 5

#define STEPPER2_IN1 6
#define STEPPER2_IN2 7
#define STEPPER2_IN3 8
#define STEPPER2_IN4 9

#define SERVO_PIN 15

#define LED_PIN 25
// ---------------- STEPPER CONFIGURATION --------------------

#define STEPPER_DELAY_MS 3
#define MAX_STEPS 10000

typedef struct
{
    uint8_t pins[4];
    int phase;
    int32_t position_steps;
} Stepper;

// Half-step sequence for 28BYJ-48
static const uint8_t HALF_STEP_SEQUENCE[8][4] = {
    {1, 0, 0, 0},
    {1, 1, 0, 0},
    {0, 1, 0, 0},
    {0, 1, 1, 0},
    {0, 0, 1, 0},
    {0, 0, 1, 1},
    {0, 0, 0, 1},
    {1, 0, 0, 1}};

static Stepper stepper1 = {
    {STEPPER1_IN1, STEPPER1_IN2,
     STEPPER1_IN3, STEPPER1_IN4},
    0,
    0};

static Stepper stepper2 = {
    {STEPPER2_IN1, STEPPER2_IN2,
     STEPPER2_IN3, STEPPER2_IN4},
    0,
    0};

static char command_buffer[100];
static size_t command_index = 0;
static bool command_line_too_long = false;

// ---------------- SERVO CONFIGURATION ----------------------

#define SERVO_FREQUENCY 50
#define SERVO_MIN_ANGLE 45
#define SERVO_MAX_ANGLE 135

static uint servo_slice;
static uint servo_channel;

// ============================================================
// GPIO INITIALIZATION
// ============================================================

static void stepper_init(Stepper *motor)
{
    for (int i = 0; i < 4; i++)
    {
        gpio_init(motor->pins[i]);
        gpio_set_dir(motor->pins[i], GPIO_OUT);
        gpio_put(motor->pins[i], 0);
    }

    motor->phase = 0;
    motor->position_steps = 0;
}

static void release_stepper(Stepper *motor)
{
    for (int i = 0; i < 4; i++)
    {
        gpio_put(motor->pins[i], 0);
    }
}

// ============================================================
// STEPPER CONTROL
// ============================================================

static void stepper_apply_phase(Stepper *motor)
{
    for (int i = 0; i < 4; i++)
    {
        gpio_put(
            motor->pins[i],
            HALF_STEP_SEQUENCE[motor->phase][i]);
    }
}

static bool poll_stop_command(void)
{
    bool stop_received = false;

    while (true)
    {
        int character = getchar_timeout_us(0);
        if (character == PICO_ERROR_TIMEOUT)
        {
            break;
        }

        if (character == '\r' || character == '\n')
        {
            if (command_line_too_long)
            {
                printf("ERR LINE_TOO_LONG\n");
            }
            else if (command_index > 0)
            {
                command_buffer[command_index] = '\0';
                if (strcmp(command_buffer, "STOP") == 0)
                {
                    stop_received = true;
                }
                else
                {
                    printf("ERR BUSY\n");
                }
            }
            command_index = 0;
            command_line_too_long = false;
        }
        else if (!command_line_too_long && isprint((unsigned char)character))
        {
            if (command_index < sizeof(command_buffer) - 1)
            {
                command_buffer[command_index++] = (char)character;
            }
            else
            {
                command_line_too_long = true;
            }
        }
    }

    return stop_received;
}

static bool rotate_stepper(
    Stepper *motor,
    int steps,
    int direction,
    int *steps_done)
{
    *steps_done = 0;
    for (int i = 0; i < steps; i++)
    {
        if (poll_stop_command())
        {
            release_stepper(&stepper1);
            release_stepper(&stepper2);
            printf("OK STOP STEPPERS_RELEASED\n");
            return false;
        }

        motor->phase =
            (motor->phase + direction + 8) % 8;

        stepper_apply_phase(motor);
        motor->position_steps += direction;
        *steps_done = i + 1;

        sleep_ms(STEPPER_DELAY_MS);
    }

    release_stepper(motor);
    return true;
}

// ============================================================
// SERVO INITIALIZATION
// ============================================================

static void servo_init(void)
{
    gpio_init(SERVO_PIN);
    gpio_set_dir(SERVO_PIN, GPIO_OUT);
    gpio_put(SERVO_PIN, 0);

    servo_slice = pwm_gpio_to_slice_num(SERVO_PIN);
    servo_channel = pwm_gpio_to_channel(SERVO_PIN);

    pwm_set_enabled(servo_slice, false);

    // 125 MHz / 100 = 1.25 MHz
    // 1.25 MHz / 25000 = 50 Hz
    pwm_set_clkdiv(servo_slice, 100.0f);
    pwm_set_wrap(servo_slice, 24999);

    pwm_set_chan_level(servo_slice, servo_channel, 0);
}

// ============================================================
// SERVO CONTROL
// ============================================================

static void set_servo_angle(int angle)
{
    // Map angle to pulse width:
    // 0 degrees   = 500 us
    // 180 degrees = 2500 us

    uint32_t pulse_us =
        500 + ((uint32_t)angle * 2000) / 180;

    // PWM counter runs at 1.25 MHz.
    // One counter tick = 0.8 microseconds.
    uint32_t duty_count =
        (pulse_us * 5) / 4;

    pwm_set_chan_level(
        servo_slice,
        servo_channel,
        duty_count);

    gpio_set_function(SERVO_PIN, GPIO_FUNC_PWM);
    pwm_set_enabled(servo_slice, true);

}
// ===========================================================
// LED blink
// ============================================================

static void led_init(void)
{
    gpio_init(LED_PIN);
    gpio_set_dir(LED_PIN, GPIO_OUT);
    gpio_put(LED_PIN, 0);
}

static void led_heartbeat(void)
{
    static absolute_time_t last_toggle;
    static bool led_state = false;

    if (absolute_time_diff_us(last_toggle, get_absolute_time()) >= 500000)
    {
        led_state = !led_state;
        gpio_put(LED_PIN, led_state);
        last_toggle = get_absolute_time();
    }
}

// ============================================================
// COMMAND HELP
// ============================================================

static bool parse_integer(const char *text, long *value)
{
    char *end = NULL;
    errno = 0;
    *value = strtol(text, &end, 10);
    return end != text && *end == '\0' && errno != ERANGE;
}

// ============================================================
// COMMAND PARSER
// ============================================================

static void process_command(char *command)
{
    char *operation = strtok(command, " \t");
    char *argument = strtok(NULL, " \t");
    char *direction_text = strtok(NULL, " \t");
    char *extra_argument = strtok(NULL, " \t");
    long value = 0;

    if (operation == NULL)
    {
        return;
    }

    if (strcmp(operation, "HELP") == 0)
    {
        if (argument != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }

        printf("OK HELP SERVO <45..135>; STEPPER1|STEPPER2 <1..%d> <CW|CCW>; STATUS; POSITION; STOP\n",
               MAX_STEPS);
        return;
    }

    if (strcmp(operation, "STATUS") == 0)
    {
        if (argument != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }

        printf("OK STATUS READY\n");
        return;
    }

    if (strcmp(operation, "POSITION") == 0)
    {
        if (argument != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }

        printf("OK POSITION stepper1_steps=%ld stepper2_steps=%ld reference=relative\n",
               (long)stepper1.position_steps,
               (long)stepper2.position_steps);
        return;
    }

    if (strcmp(operation, "STOP") == 0)
    {
        if (argument != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }

        release_stepper(&stepper1);
        release_stepper(&stepper2);
        printf("OK STOP STEPPERS_RELEASED\n");
        return;
    }

    if (strcmp(operation, "SERVO") == 0)
    {
        if (argument == NULL || direction_text != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }
        if (!parse_integer(argument, &value))
        {
            printf("ERR INVALID_NUMBER\n");
            return;
        }
        if (value < SERVO_MIN_ANGLE || value > SERVO_MAX_ANGLE)
        {
            printf("ERR SERVO_RANGE min=%d max=%d\n",
                   SERVO_MIN_ANGLE, SERVO_MAX_ANGLE);
            return;
        }

        set_servo_angle((int)value);
        printf("OK SERVO angle=%ld\n", value);
        return;
    }

    if (strcmp(operation, "STEPPER1") == 0 ||
        strcmp(operation, "STEPPER2") == 0)
    {
        if (argument == NULL || direction_text == NULL ||
            extra_argument != NULL)
        {
            printf("ERR ARGUMENTS\n");
            return;
        }
        if (!parse_integer(argument, &value))
        {
            printf("ERR INVALID_NUMBER\n");
            return;
        }
        if (value < 1 || value > MAX_STEPS)
        {
            printf("ERR STEP_RANGE min=1 max=%d\n", MAX_STEPS);
            return;
        }

        int direction;
        if (strcmp(direction_text, "CW") == 0)
        {
            direction = 1;
        }
        else if (strcmp(direction_text, "CCW") == 0)
        {
            direction = -1;
        }
        else
        {
            printf("ERR DIRECTION expected=CW|CCW\n");
            return;
        }

        Stepper *motor = strcmp(operation, "STEPPER1") == 0
                             ? &stepper1
                             : &stepper2;
        int steps_done = 0;
        bool completed =
            rotate_stepper(motor, (int)value, direction, &steps_done);
        if (completed)
        {
            printf("OK %s steps=%d direction=%s\n",
                   operation, steps_done, direction_text);
        }
        else
        {
            printf("OK %s steps_done=%d direction=%s stopped=1\n",
                   operation, steps_done, direction_text);
        }
        return;
    }

    printf("ERR UNKNOWN_COMMAND\n");
}

// ============================================================
// MAIN
// ============================================================

int main(void)
{
    stdio_init_all();

    led_init();

    // Initialize motors and servo
    stepper_init(&stepper1);
    stepper_init(&stepper2);

    servo_init();

    bool announced_ready = false;

    while (true)
    {
        led_heartbeat();

        if (!stdio_usb_connected())
        {
            command_index = 0;
            command_line_too_long = false;
            announced_ready = false;
            tight_loop_contents();
            continue;
        }

        if (!announced_ready)
        {
            printf("READY IVI_ARM 1\n");
            announced_ready = true;
        }

        int character = getchar_timeout_us(10000);

        if (character == PICO_ERROR_TIMEOUT)
        {
            continue;
        }

        if (character == '\r' || character == '\n')
        {
            if (command_line_too_long)
            {
                printf("ERR LINE_TOO_LONG\n");
            }
            else if (command_index > 0)
            {
                command_buffer[command_index] = '\0';
                process_command(command_buffer);
            }
            command_index = 0;
            command_line_too_long = false;
        }
        else if (!command_line_too_long && isprint((unsigned char)character))
        {
            if (command_index < sizeof(command_buffer) - 1)
            {
                command_buffer[command_index++] = (char)character;
            }
            else
            {
                command_line_too_long = true;
            }
        }
    }

    return 0;
}

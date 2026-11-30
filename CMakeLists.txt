
cmake_minimum_required(VERSION 3.13)

include(pico_sdk_import.cmake)

project(ivi_arm_firmware C CXX ASM)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

pico_sdk_init()

add_executable(ivi_arm_firmware
    main.c
)

target_link_libraries(ivi_arm_firmware
    pico_stdlib
    hardware_pwm
)

# USB serial enabled, UART serial disabled
pico_enable_stdio_usb(ivi_arm_firmware 1)
pico_enable_stdio_uart(ivi_arm_firmware 0)

# Generate UF2, ELF, HEX and BIN files
pico_add_extra_outputs(ivi_arm_firmware)

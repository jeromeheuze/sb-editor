# Builds an SB Editor project for one Windows CE device. build.sh passes the settings.
cmake_minimum_required(VERSION 3.20)
project(sb_app C)
include(Grimace)

# Shared code sits in src/, Windows CE code in src/wince/.
file(GLOB sources CONFIGURE_DEPENDS "${SB_SOURCE}/*.c" "${SB_SOURCE}/wince/*.c")
file(GLOB resources CONFIGURE_DEPENDS "${SB_SOURCE}/wince/*.rc")
if(GRIMACE_PLATFORM STREQUAL "pocketpc")
  # Without this, Windows Mobile runs the program at half the screen's resolution.
  list(APPEND resources "${CMAKE_CURRENT_LIST_DIR}/hires.rc")
endif()

set(options OUTPUT "${SB_NAME}.exe")
if(EXISTS "${SB_SOURCE}/wince/app.ico")
  list(APPEND options ICON "${SB_SOURCE}/wince/app.ico")
endif()
if(resources)
  list(APPEND options RESOURCES ${resources})
endif()

# Sources come first: RESOURCES takes everything after it.
grimace_add_executable(app ${sources} ${options})
target_include_directories(app PRIVATE "${SB_SOURCE}")
target_compile_options(app PRIVATE -Wall)
grimace_package("${SB_NAME}" PROVIDER "SB Editor" TARGETS app SHORTCUTS app "${SB_NAME}" FORMATS cab)

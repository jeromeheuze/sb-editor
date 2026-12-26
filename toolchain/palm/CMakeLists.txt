# Builds an SB Editor project for Palm OS 5. build.sh passes the settings.
cmake_minimum_required(VERSION 3.20)
project(sb_app C)
include(Grimpalm)

# Shared code sits in src/, Palm OS code in src/palm/.
file(GLOB sources CONFIGURE_DEPENDS "${SB_SOURCE}/*.c" "${SB_SOURCE}/palm/*.c")

set(options NAME "${SB_NAME}" CREATOR "${SB_CREATOR}" OUTPUT "${SB_NAME}.prc")
if(EXISTS "${SB_SOURCE}/palm/icon.png")
  list(APPEND options ICON "${SB_SOURCE}/palm/icon.png")
endif()
if(EXISTS "${SB_SOURCE}/palm/icon-small.png")
  list(APPEND options SMALL_ICON "${SB_SOURCE}/palm/icon-small.png")
endif()
grimpalm_add_executable(app ${sources} ${options})
target_include_directories(app PRIVATE "${SB_SOURCE}")
target_compile_options(app PRIVATE -Wall)

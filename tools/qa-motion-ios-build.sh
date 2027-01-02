#!/bin/bash
# Hosted-only, same Release flags and Hermes wrapper as ios.yml. PR #443:
# Xcode must link __TEXT,__entitlements; post-build signature entitlements
# are not a substitute and can prevent the simulator app from launching.
set -euo pipefail
# macOS Bash 3.2 does not apply errexit to standalone [[ ... ]] commands.
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == macOS ]] || exit 1
[[ ${GITHUB_REF:-} == refs/heads/qa/chat-motion-2644 ]] || exit 1
[[ $(git rev-parse HEAD) == 72451d487eb4419544fa460ece8846f950e2ee94 ]] || exit 1
status=$(git status --porcelain) || exit 1
[[ -z $status && $(cat release/build-number.txt) == 2644 ]] || exit 1
# Match the reference main simulator, not a signed tag / distribution build.
export LOCAL_OPERATOR_MOBILE_VERSION=0.0.0 LOCAL_OPERATOR_MOBILE_VERSION_CODE=2644
xcodebuild -version
pnpm install --frozen-lockfile
pnpm exec expo prebuild --platform ios --clean --no-install
(cd ios && pod install)
node scripts/ci/ios-project.ts --root ios > "$RUNNER_TEMP/qa-project.txt"
node scripts/ci/ios-simulator.ts --prefer 'iPhone 17' > "$RUNNER_TEMP/qa-device.txt"
workspace=$(sed -n 's/^workspace=//p' "$RUNNER_TEMP/qa-project.txt")
scheme=$(sed -n 's/^scheme=//p' "$RUNNER_TEMP/qa-project.txt")
selected=$(sed -n 's/^udid=//p' "$RUNNER_TEMP/qa-device.txt")
[[ -d $workspace && $scheme == LocalOperator && $selected =~ ^[0-9A-Fa-f-]{36}$ ]] || exit 1
real_hermesc=$(node -e '
  try {
    const path = require("path");
    const { createRequire } = require("module");
    const rnReq = createRequire(require.resolve("react-native/package.json"));
    process.stdout.write(path.join(path.dirname(rnReq.resolve("hermes-compiler/package.json")), "hermesc/osx-bin/hermesc"));
  } catch {}
')
if [[ ! -x $real_hermesc ]]; then real_hermesc="$PWD/ios/Pods/hermes-engine/destroot/bin/hermesc"; fi
[[ -x $real_hermesc ]] || exit 1
{
  echo '#!/bin/bash'
  echo 'set -euo pipefail'
  printf 'real_hermesc=%q\n' "$real_hermesc"
  cat <<'WRAPPER'
args=()
for arg in "$@"; do
  if [ "$arg" = -O ]; then args+=(-O0); else args+=("$arg"); fi
done
exec "$real_hermesc" ${args[@]+"${args[@]}"}
WRAPPER
} > "$RUNNER_TEMP/hermesc-sim"
chmod +x "$RUNNER_TEMP/hermesc-sim"
xcodebuild -workspace "$workspace" -scheme "$scheme" -configuration Release \
  -destination "platform=iOS Simulator,id=$selected" \
  -derivedDataPath "$RUNNER_TEMP/DerivedData" -quiet \
  ONLY_ACTIVE_ARCH=YES DEBUG_INFORMATION_FORMAT=dwarf GCC_OPTIMIZATION_LEVEL=0 \
  SWIFT_OPTIMIZATION_LEVEL=-Onone SWIFT_COMPILATION_MODE=singlefile \
  HERMES_CLI_PATH="$RUNNER_TEMP/hermesc-sim" COMPILATION_CACHE_ENABLE_CACHING=YES \
  COMPILATION_CACHE_CAS_PATH="$RUNNER_TEMP/DerivedData/CompilationCache.noindex" \
  SWIFT_ENABLE_EXPLICIT_MODULES=YES CLANG_ENABLE_EXPLICIT_MODULES=YES \
  SWIFT_ENABLE_PREFIX_MAPPING=YES CLANG_ENABLE_PREFIX_MAPPING=YES build
# No account, profile or entitlement values in evidence. ONLY_ACTIVE_ARCH on the
# arm64 hosted runner produces a thin executable; segedit requires one slice.
app="$RUNNER_TEMP/DerivedData/Build/Products/Release-iphonesimulator/LocalOperator.app"
[[ $(lipo -archs "$app/LocalOperator") == arm64 && ! -e "$app/embedded.mobileprovision" ]] || exit 1
codesign --verify "$app"
codesign -dv "$app" 2>&1 | grep -x 'Signature=adhoc'
segedit "$app/LocalOperator" -extract __TEXT __entitlements "$RUNNER_TEMP/qa-linked.plist"
python3 - "$RUNNER_TEMP/qa-linked.plist" <<'PY'
import plistlib, sys
from pathlib import Path
entitlements = plistlib.loads(Path(sys.argv[1]).read_bytes().rstrip(b'\0'))
if not (entitlements.get('application-identifier') or entitlements.get('keychain-access-groups')):
    sys.exit('No linked simulator Keychain identity')
print('Linked entitlement keys:', sorted(entitlements))
PY

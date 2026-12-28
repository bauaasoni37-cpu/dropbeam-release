#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
BUILD_DIR="$ANDROID_DIR/build"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
ANDROID_JAR="$SDK_DIR/platforms/android-35/android.jar"

# Keep Android assets synced with latest public/
rm -rf "$ANDROID_DIR/assets/www"
mkdir -p "$ANDROID_DIR/assets/www"
cp -r "$ROOT_DIR/public/"* "$ANDROID_DIR/assets/www/"

# Clean build output
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/compiled" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex"

echo "1/6 Compiling Android resources (aapt2)..."
"$BUILD_TOOLS/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD_DIR/compiled/res.zip"

echo "2/6 Linking resources & assets (aapt2)..."
"$BUILD_TOOLS/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  -A "$ANDROID_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  -o "$BUILD_DIR/unaligned.apk" \
  "$BUILD_DIR/compiled/res.zip"

echo "3/6 Compiling Java sources (javac)..."
javac -source 11 -target 11 \
  -cp "$ANDROID_JAR" \
  -d "$BUILD_DIR/classes" \
  "$BUILD_DIR/gen/app/dropbeam/R.java" \
  "$ANDROID_DIR/src/app/dropbeam/LocalSignalingServer.java" \
  "$ANDROID_DIR/src/app/dropbeam/MainActivity.java"

echo "4/6 Converting bytecode to DEX (d8)..."
find "$BUILD_DIR/classes" -name '*.class' > "$BUILD_DIR/classes.list"
"$BUILD_TOOLS/d8" --lib "$ANDROID_JAR" --output "$BUILD_DIR/dex" @"$BUILD_DIR/classes.list"

echo "5/6 Packaging & zipaligning APK..."
(cd "$BUILD_DIR/dex" && zip -u "$BUILD_DIR/unaligned.apk" classes.dex >/dev/null)
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

echo "6/6 Signing APK..."
KEYSTORE="$BUILD_DIR/dropbeam-debug.keystore"
keytool -genkeypair -v \
  -keystore "$KEYSTORE" \
  -alias dropbeam \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -storepass dropbeam123 \
  -keypass dropbeam123 \
  -dname "CN=DropBeam, O=LocalShare, C=IN" >/dev/null 2>&1

"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:dropbeam123 \
  --key-pass pass:dropbeam123 \
  --out "$ROOT_DIR/DropBeam.apk" \
  "$BUILD_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$ROOT_DIR/DropBeam.apk"
ls -lh "$ROOT_DIR/DropBeam.apk"
echo "✅ Built & verified: $ROOT_DIR/DropBeam.apk"

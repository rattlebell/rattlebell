# bell from its npm package, which is one file for every system and needs nothing but Node.js.
{
  lib,
  stdenvNoCC,
  fetchurl,
  nodejs-slim_24,
}:

let
  # Written by apps/cli/release/write-package-manifests.ts at each release.
  release = lib.importJSON ./release.json;
  manifest = lib.importJSON ../../apps/cli/package.json;
in
stdenvNoCC.mkDerivation {
  pname = "rattlebell";
  inherit (release) version;

  src = fetchurl {
    url = "https://registry.npmjs.org/rattlebell/-/rattlebell-${release.version}.tgz";
    inherit (release) hash;
  };

  # The fixup of the build points the first line of bell.mjs at this Node.js.
  buildInputs = [ nodejs-slim_24 ];

  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out/bin $out/lib/rattlebell
    cp -r . $out/lib/rattlebell
    chmod +x $out/lib/rattlebell/dist/bell.mjs

    for name in ${toString (lib.attrNames manifest.bin)}; do
      ln -s ../lib/rattlebell/dist/bell.mjs $out/bin/$name
    done

    runHook postInstall
  '';

  meta = {
    inherit (manifest) description homepage;
    license = lib.getLicenseFromSpdxId manifest.license;
    mainProgram = "bell";
  };
}

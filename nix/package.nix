# Everything a host needs to run the stack: the built UI and the deploy files.
#   $out/site         static terminal UI
#   $out/infra        compose file, nginx template, nsjail base image
#   $out/challenges   sample challenges
{
  lib,
  stdenv,
  nodejs,
  pnpm,
  fetchPnpmDeps,
  pnpmConfigHook,
}:
stdenv.mkDerivation (finalAttrs: {
  pname = "editactf";
  version = "0.1.0";

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../app
      ../lib
      ../public
      ../scripts
      ../themes
      ../infra
      ../challenges
      ../package.json
      ../pnpm-lock.yaml
      ../pnpm-workspace.yaml
      ../tsconfig.json
    ];
  };

  nativeBuildInputs = [nodejs pnpm pnpmConfigHook];

  # update after changing pnpm-lock.yaml: set to lib.fakeHash, build, copy the reported hash
  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    fetcherVersion = 4;
    hash = "sha256-n8FDwdGSpQtENH5ov24Eh9GfArGmOT/QMPbWIBkyde8=";
  };

  buildPhase = ''
    runHook preBuild
    node_modules/.bin/tsc --noEmit
    node scripts/build.mjs
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r out $out/site
    cp -r infra challenges $out/
    rm -f $out/infra/.env
    runHook postInstall
  '';
})

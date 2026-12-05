{
  description = "EditaCTF development shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = {nixpkgs, ...}: let
    eachSystem = f:
      nixpkgs.lib.genAttrs ["x86_64-linux" "aarch64-linux"]
      (system: f nixpkgs.legacyPackages.${system});
  in {
    devShells = eachSystem (pkgs: {
      default = pkgs.mkShell {
        # Podman itself comes from the host: rootless containers need its setup.
        packages = with pkgs; [
          nodejs # build, tests
          pnpm
          python3 # challenge tools and tests
          chromium # UI tests
          podman-compose # stack tests
          websocat
          curl
          binutils # nm, for the exploit scripts
        ];
      };
    });
  };
}

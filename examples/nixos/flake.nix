{
  description = "Reference NixOS deployment of EditaCTF: one host, agenix secrets, no tack";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    agenix = {
      url = "github:ryantm/agenix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Pin a commit for reproducible deploys: github:snuc-coding/EditaCTF_CLI/<rev>.
    # `nix flake update editactf` moves the pin.
    editactf = {
      url = "github:snuc-coding/EditaCTF_CLI/ctfd-port";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = {
    nixpkgs,
    agenix,
    editactf,
    ...
  } @ inputs: {
    nixosConfigurations.ctf = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux"; # or aarch64-linux
      specialArgs = {inherit inputs;};
      modules = [
        agenix.nixosModules.default
        editactf.nixosModules.default # nix/module.nix: the custom.ctf options
        ./configuration.nix
      ];
    };
  };
}

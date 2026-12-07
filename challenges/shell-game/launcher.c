/* ./chall in the jail. It is setgid to the flag's group, which qemu cannot do for an
 * x86-64 binary by itself. The environment is dropped: QEMU_* variables would let a
 * player steer an emulator that can read the flag. */
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char **args = calloc(argc + 2, sizeof *args);
    char *env[] = {NULL};
    if (!args)
        return 1;
    args[0] = "qemu-x86_64-static";
    args[1] = "/srv/.chall.x86_64";
    for (int i = 1; i < argc; i++)
        args[i + 1] = argv[i];
    execve("/bin/qemu-x86_64-static", args, env);
    perror("execve");
    return 1;
}

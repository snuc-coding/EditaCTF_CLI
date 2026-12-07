#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1], "open-sesame") != 0) {
        puts("usage: chall <magic words>");
        return 1;
    }
    char flag[64];
    int fd = open("flag.txt", O_RDONLY);
    ssize_t n = read(fd, flag, sizeof flag);
    if (n <= 0) {
        puts("Right words, but this copy has no flag. Try the one on the server.");
        return 1;
    }
    write(1, flag, n);
    return 0;
}

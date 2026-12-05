#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

int main(void) {
    struct {
        char name[32];
        volatile int is_admin;
    } user = {{0}, 0};

    setvbuf(stdout, NULL, _IONBF, 0);
    puts("Who goes there?");
    read(0, user.name, 64);

    if (!user.is_admin) {
        puts("You are not an admin.");
        return 0;
    }
    char flag[64];
    int fd = open("flag.txt", O_RDONLY);
    ssize_t n = read(fd, flag, sizeof flag);
    puts("Welcome, admin.");
    write(1, flag, n > 0 ? n : 0);
    return 0;
}

#include <stdio.h>
#include <unistd.h>

void win(void) {
    char *argv[] = {"sh", NULL};
    char *envp[] = {"PATH=/bin", NULL};
    execve("/bin/sh", argv, envp);
}

void vuln(void) {
    char buf[32];
    puts("What is your name?");
    read(0, buf, 200);
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    vuln();
    puts("Bye!");
    return 0;
}

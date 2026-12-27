// The program inside Curve.app. It starts Curve in the background with the app's own copy of Node.
// It is not a shell script, because macOS then takes the app for an old Intel one and asks to install Rosetta.
#include <libgen.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/param.h>
#include <unistd.h>

#if defined(__arm64__)
#define KIND "arm64"
#else
#define KIND "x64"
#endif

int main(int count, char **options) {
    char link[MAXPATHLEN], program[MAXPATHLEN], node[MAXPATHLEN * 2], script[MAXPATHLEN * 2];
    uint32_t size = sizeof link;
    if (_NSGetExecutablePath(link, &size) != 0 || realpath(link, program) == NULL) return 1;
    const char *folder = dirname(program);
    snprintf(node, sizeof node, "%s/../Resources/node/%s/node", folder, KIND);
    snprintf(script, sizeof script, "%s/../Resources/curve/install/start.mjs", folder);

    char **command = calloc((size_t)count + 2, sizeof *command);
    if (command == NULL) return 1;
    command[0] = node;
    command[1] = script;
    for (int i = 1; i < count; i++) command[i + 1] = options[i];
    execv(node, command);
    perror(node);
    return 1;
}

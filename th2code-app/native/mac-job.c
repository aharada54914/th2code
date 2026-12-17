// Darwin CLI supervisor. Keep the leader unreaped until its process group
// has been signalled. Never infer ownership from an executable name or argv.
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
#include <stdbool.h>
#include <stdlib.h>
#include <sys/proc.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t stopping;
static int marker;
static struct pipe_info reader;

static void stop(int signo) {
    (void)signo;
    stopping = 1;
}

static bool identity(pid_t pid, struct proc_bsdinfo *p) {
    return pid > 1 && pid != getpid() &&
        proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, p, sizeof *p) == sizeof *p &&
        p->pbi_pid == (unsigned)pid && p->pbi_uid == geteuid() &&
        p->pbi_ruid == getuid();
}

// proc_listpids includes zombies. kill(pid, 0) still succeeds for them,
// but the default PROC_PIDTBSDINFO lookup omits them. Include them only
// to confirm a previously stopped child, never to authorize a signal.
static bool exited_now(pid_t pid) {
    if (pid <= 1) return false;
    struct proc_bsdinfo info;
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 1, &info, sizeof info) == sizeof info)
        return info.pbi_status == SZOMB;
    return kill(pid, 0) == -1 && errno == ESRCH;
}

static bool exited(pid_t pid) {
    // During exit, the PID may briefly be visible only to kill(pid, 0).
    if (exited_now(pid)) return true;
    usleep(10000);
    return exited_now(pid);
}

static bool unchanged(pid_t pid, const struct proc_bsdinfo *before) {
    struct proc_bsdinfo after;
    return identity(pid, &after) &&
        after.pbi_start_tvsec == before->pbi_start_tvsec &&
        after.pbi_start_tvusec == before->pbi_start_tvusec &&
        after.pbi_ppid == before->pbi_ppid && after.pbi_pgid == before->pbi_pgid;
}

static bool writer(pid_t pid) {
    struct pipe_fdinfo f;
    return proc_pidfdinfo(pid, marker, PROC_PIDFDPIPEINFO, &f, sizeof f) == sizeof f &&
        f.pipeinfo.pipe_handle == reader.pipe_peerhandle &&
        f.pipeinfo.pipe_peerhandle == reader.pipe_handle;
}

// With our read end open, both opaque handles must match in reverse order.
// A detached writer proves ownership only of that PID, never of its group.
static void stop_writers(void) {
    int size = proc_listpids(PROC_UID_ONLY, geteuid(), NULL, 0);
    if (size <= 0) return;
    pid_t *ids = malloc(size);
    if (!ids) return;
    int bytes = proc_listpids(PROC_UID_ONLY, geteuid(), ids, size);
    for (int i = 0; i < bytes / (int)sizeof(pid_t); i++) {
        pid_t pid = ids[i];
        struct proc_bsdinfo p;
        if (pid > 1 && pid != getpid() && writer(pid) && identity(pid, &p) &&
            unchanged(pid, &p) && writer(pid))
            kill(pid, SIGKILL);
    }
    free(ids);
}

// Some launchers close all extra descriptors. While the CLI is still alive,
// walk its tree deepest first and revalidate the whole path at signal time.
struct path {
    pid_t pid;
    struct proc_bsdinfo info;
    const struct path *parent;
};

static bool stop_detached(const struct path *parent, unsigned depth) {
    if (depth > 64) return false;
    int size = proc_listpids(PROC_PPID_ONLY, parent->pid, NULL, 0);
    if (size <= 0) return size == 0;
    pid_t *ids = malloc(size);
    if (!ids) return false;
    int bytes = proc_listpids(PROC_PPID_ONLY, parent->pid, ids, size);
    bool ok = bytes >= 0 && bytes < size;
    for (int i = 0; i < bytes / (int)sizeof(pid_t); i++) {
        struct path child = {.pid = ids[i], .parent = parent};
        if (!identity(child.pid, &child.info) ||
            child.info.pbi_ppid != (unsigned)parent->pid) {
            if (!exited(child.pid)) ok = false;
            continue;
        }
        if (!stop_detached(&child, depth + 1)) ok = false;
        if (child.info.pbi_pgid != (unsigned)child.pid) continue;
        const struct path *p = &child;
        while (p && unchanged(p->pid, &p->info)) p = p->parent;
        if (p) {
            if (!exited(child.pid)) ok = false;
        } else if (kill(-child.pid, SIGKILL) && errno != ESRCH && !exited(child.pid)) ok = false;
    }
    free(ids);
    return ok;
}

static void unconfirmed(void) {
    signal(SIGUSR1, SIG_DFL);
    sigset_t set;
    sigemptyset(&set);
    sigaddset(&set, SIGUSR1);
    sigprocmask(SIG_UNBLOCK, &set, NULL);
    raise(SIGUSR1);
    _exit(125);
}

int main(int argc, char **argv) {
    if (argc < 3) return 125;
    char *end;
    long host = strtol(argv[1], &end, 10);
    if (*end || host <= 1 || host != getppid()) return 125;
    struct sigaction action = {.sa_handler = stop, .sa_flags = SA_NOCLDSTOP};
    sigemptyset(&action.sa_mask);
    if (sigaction(SIGTERM, &action, NULL) || sigaction(SIGCHLD, &action, NULL))
        return 125;

    int pipefd[2];
    struct pipe_fdinfo f;
    if (pipe(pipefd) || pipefd[0] < 3 ||
        (marker = fcntl(pipefd[1], F_DUPFD, 128)) < 0 ||
        fcntl(pipefd[0], F_SETFL, O_NONBLOCK) ||
        proc_pidfdinfo(getpid(), pipefd[0], PROC_PIDFDPIPEINFO, &f, sizeof f) != sizeof f)
        return 125;
    close(pipefd[1]);
    reader = f.pipeinfo;
    if (!reader.pipe_handle || !reader.pipe_peerhandle || !writer(getpid()) ||
        stopping || getppid() != host) return 125;

    pid_t leader = fork();
    if (leader < 0) return 125;
    if (!leader) {
        close(pipefd[0]);
        signal(SIGCHLD, SIG_DFL);
        signal(SIGTERM, SIG_DFL);
        signal(SIGPIPE, SIG_DFL);
        if (setpgid(0, 0)) _exit(125);
        execvp(argv[2], argv + 2);
        _exit(127);
    }
    close(marker);
    for (int fd = 0; fd < 3; fd++) close(fd);
    while (!stopping && getppid() == host) usleep(50000);

    struct path root = {.pid = leader};
    bool ok = true;
    if (identity(leader, &root.info) && root.info.pbi_ppid == (unsigned)getpid())
        ok = stop_detached(&root, 0);
    // The direct child cannot have its PID reused until waitpid. Kill it
    // individually too in case cancellation raced its initial setpgid.
    if (kill(leader, SIGKILL) && errno != ESRCH) ok = false;
    // Darwin returns EPERM when only a zombie remains in the group.
    if (kill(-leader, SIGKILL) && errno != ESRCH && errno != EPERM)
        ok = false;
    int status;
    bool reaped = false;
    uint64_t deadline = clock_gettime_nsec_np(CLOCK_MONOTONIC) + 5000000000ULL;
    do {
        if (!reaped) {
            pid_t pid = waitpid(leader, &status, WNOHANG);
            if (pid < 0 && errno != EINTR) unconfirmed();
            reaped = pid == leader;
        }
        char buf[4096];
        ssize_t n = read(pipefd[0], buf, sizeof buf);
        pid_t members[2];
        if (n == 0 && reaped &&
            proc_listpids(PROC_PGRP_ONLY, leader, members, sizeof members) == 0) {
            if (!ok) unconfirmed();
            return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
        }
        if (n < 0 && errno != EINTR && errno != EAGAIN) unconfirmed();
        if (n != 0 && reaped) stop_writers();
        usleep(10000);
    } while (clock_gettime_nsec_np(CLOCK_MONOTONIC) < deadline);
    unconfirmed();
}

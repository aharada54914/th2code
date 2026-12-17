// Host-side contract only. No Win32 kernel or real process is involved.
// clang -std=c11 -Wall -Wextra -Werror test/job-contract.c -o /tmp/job-contract
#ifdef NDEBUG
#error Contract checks require assertions
#endif
#include <assert.h>
#include <stdio.h>
#include <string.h>
#define JOB_TEST
#include "../native/job.c"

enum fault {
    OK, OPEN, JOB, SET, ASSIGN, OWNER_GONE, OWNER_ERROR,
    INHERIT_IN, INHERIT_OUT, INHERIT_ERR, SPAWN, OWNER_DIED, WAIT_ERROR, CODE, IGNORED
};
static enum fault fault;
static char owner, jobHandle, self, proc, streams[3];
static unsigned stage, seen, inherited, cases;
static const WCHAR *expectedExe, *expectedLine;
static DWORD expectedPid, childCode;

static void step(unsigned n) {
    assert(stage == n);
    ++stage;
}

static void same(const WCHAR *s, const WCHAR *expected) {
    assert(s && expected);
    while (*expected) assert(*s++ == *expected++);
    assert(!*s);
}

HANDLE OpenProcess(DWORD access, int inherit, DWORD pid) {
    step(0);
    assert(access == 0x00100000 && !inherit && pid == expectedPid);
    return fault == OPEN ? NULL : &owner;
}

HANDLE CreateJobObjectW(void *attrs, WCHAR *name) {
    step(1);
    assert(!attrs && !name);
    return fault == JOB ? NULL : &jobHandle;
}

int SetInformationJobObject(HANDLE job, DWORD type, void *info, DWORD size) {
    step(2);
    assert(job == &jobHandle && type == 9 && size == 144);
    assert(((LIMITS *)info)->flags == 0x2000);
    return fault != SET;
}

HANDLE GetCurrentProcess(void) {
    step(3);
    return &self;
}

int AssignProcessToJobObject(HANDLE job, HANDLE process) {
    step(4);
    assert(job == &jobHandle && process == &self);
    return fault != ASSIGN;
}

DWORD WaitForSingleObject(HANDLE process, DWORD ms) {
    step(5);
    assert(process == &owner && !ms);
    if (fault == OWNER_ERROR) return 0xffffffffu;
    return fault == OWNER_GONE ? 0 : 258;
}

HANDLE GetStdHandle(DWORD id) {
    assert(stage == 6);
    unsigned index = (DWORD)-10 - id;
    assert(index < 3 && !(seen & (1u << index)));
    seen |= 1u << index;
    if (fault == IGNORED && index != 1) return index == 0 ? NULL : (HANDLE)-1;
    return &streams[index];
}

int SetHandleInformation(HANDLE h, DWORD mask, DWORD value) {
    assert(stage == 6 && mask == 1 && value == 1);
    for (unsigned i = 0; i < 3; ++i) {
        if (h != &streams[i]) continue;
        unsigned bit = 1u << i;
        assert((seen & bit) && !(inherited & bit));
        inherited |= bit;
        return fault != INHERIT_IN + i;
    }
    assert(0 && "Only stdio may be inheritable");
    return 0;
}

int CreateProcessW(WCHAR *exe, WCHAR *args, void *pa, void *ta, int inherit,
                   DWORD flags, void *env, WCHAR *cwd, STARTUP *si, PROCESS *pi) {
    step(6);
    assert(seen == 7 && inherited == (fault == IGNORED ? 2u : 7u));
    same(exe, expectedExe);
    same(args, expectedLine);
    assert(!pa && !ta && inherit == 1 && flags == 0x08000000 && !env && !cwd);
    assert(si->size == 104 && si->flags == 0x100);
    assert(si->output == &streams[1]);
    if (fault == IGNORED) assert(!si->input && si->error == (HANDLE)-1);
    else assert(si->input == &streams[0] && si->error == &streams[2]);
    if (fault == SPAWN) return 0;
    pi->process = &proc;
    return 1;
}

DWORD WaitForMultipleObjects(DWORD count, HANDLE *handles, int all, DWORD ms) {
    step(7);
    assert(count == 2 && !all && ms == 0xffffffffu);
    assert(handles[0] == &owner && handles[1] == &proc);
    if (fault == WAIT_ERROR) return 0xffffffffu;
    return fault == OWNER_DIED ? 0 : 1;
}

int GetExitCodeProcess(HANDLE h, DWORD *out) {
    step(8);
    assert(h == &proc);
    *out = childCode;
    return fault != CODE;
}

static void check(const WCHAR *line, enum fault f, DWORD result, unsigned last) {
    WCHAR input[32768];
    size_t n = 0;
    do {
        assert(n < 32768);
        input[n] = line[n];
    } while (line[n++]);
    memset(&startup, 0, sizeof startup);
    memset(&limits, 0, sizeof limits);
    memset(&child, 0, sizeof child);
    stage = seen = inherited = 0;
    fault = f;
    DWORD got = supervise(input);
    if (got != result || stage != last)
        fprintf(stderr, "case %u fault %d got %u at stage %u, expected %u at %u\n",
                cases + 1, f, got, stage, result, last);
    assert(got == result && stage == last);
    ++cases;
}

int main(void) {
    const WCHAR *bad[] = {
        u"", u"\"broken", u"host", u"host 0 cli", u"host 1 cli", u"host -1 cli",
        u"host 4294967296 cli", u"host 42949672960 cli", u"host 12x cli",
        u"host 12 ", u"host 12 \"\"", u"host 12 \"unterminated",
        u"host 12 cli\"oops", u"host 12 \"cli\"oops", u"\"host\"oops 12 cli"
    };
    for (size_t i=0; i<sizeof bad/sizeof *bad; ++i) check(bad[i], OK, 120, 0);

    expectedPid = 4294967295u;
    childCode = 0;
    expectedLine = expectedExe = u"C:\\bin\\cli.exe";
    check(u"host.exe 4294967295 C:\\bin\\cli.exe", OK, 0, 9);

#define CLI u"\"C:\\日本 語\\実行😀.exe\" -- \"引数 \\\"引用\\\"\" \"\" \"末尾\\\\\" & %PATH%"
    const WCHAR *line = u"\"C:\\親 アプリ\\host.exe\"\t 42 " CLI;
    expectedPid = 42;
    expectedExe = u"C:\\日本 語\\実行😀.exe";
    expectedLine = CLI;
    childCode = 0xc0000005u;
    check(line, OK, childCode, 9);
    check(line, IGNORED, childCode, 9);
    check(line, OPEN, 121, 1);
    check(line, JOB, 122, 2);
    check(line, SET, 122, 3);
    check(line, ASSIGN, 122, 5);
    check(line, OWNER_GONE, 123, 6);
    check(line, OWNER_ERROR, 123, 6);
    check(line, INHERIT_IN, 124, 6);
    check(line, INHERIT_OUT, 124, 6);
    check(line, INHERIT_ERR, 124, 6);
    check(line, SPAWN, 124, 7);
    check(line, OWNER_DIED, 125, 8);
    check(line, WAIT_ERROR, 125, 8);
    check(line, CODE, 125, 9);
    printf("A07 job Win32 API contract PASS (%u cases, simulated)\n", cases);
    return 0;
}

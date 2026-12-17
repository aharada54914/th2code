// 64-bit Windows only. No CRT, shell, command reconstruction, or shared job names.
// Keep the only job handle in this supervisor. Its exit, including TerminateProcess,
// closes the handle. The supervised process and its descendants inherit membership.
typedef unsigned int DWORD;
typedef unsigned short WCHAR;
typedef void *HANDLE;
typedef struct {
    long long perProcessTime, perJobTime;
    DWORD flags;
    unsigned long long minWorkingSet, maxWorkingSet;
    DWORD activeProcesses;
    unsigned long long affinity;
    DWORD priority, scheduling;
    unsigned long long io[6], processMemory, jobMemory, peakProcess, peakJob;
} LIMITS;
typedef struct {
    DWORD size;
    WCHAR *reserved, *desktop, *title;
    DWORD x,y,w,h,columns,rows,fill,flags;
    unsigned short show,count;
    void *reserved2;
    HANDLE input,output,error;
} STARTUP;
typedef struct { HANDLE process, thread; DWORD pid, tid; } PROCESS;
_Static_assert(sizeof(LIMITS)==144 && __builtin_offsetof(LIMITS,flags)==16, "job ABI");
_Static_assert(sizeof(STARTUP)==104 && __builtin_offsetof(STARTUP,input)==80, "startup ABI");
_Static_assert(sizeof(PROCESS)==24, "process ABI");

#ifndef JOB_TEST
#define API __declspec(dllimport)
#else
#define API
#endif
API HANDLE CreateJobObjectW(void *, WCHAR *);
API int SetInformationJobObject(HANDLE,DWORD,void *,DWORD);
API int AssignProcessToJobObject(HANDLE,HANDLE);
API HANDLE GetCurrentProcess(void);
API HANDLE OpenProcess(DWORD,int,DWORD);
API DWORD WaitForSingleObject(HANDLE,DWORD);
API DWORD WaitForMultipleObjects(DWORD,HANDLE *,int,DWORD);
API HANDLE GetStdHandle(DWORD);
API int SetHandleInformation(HANDLE,DWORD,DWORD);
API int CreateProcessW(WCHAR *,WCHAR *,void *,void *,int,DWORD,void *,WCHAR *,STARTUP *,PROCESS *);
API int GetExitCodeProcess(HANDLE,DWORD *);
API WCHAR *GetCommandLineW(void);
API void ExitProcess(DWORD);

static WCHAR executable[32768];
static STARTUP startup;
static LIMITS limits;
static PROCESS child;

// Only the supervisor path, decimal parent PID and CLI path need parsing.
// Paths are absolute .exe names supplied by the host and cannot contain quotes.
static WCHAR *pathEnd(WCHAR *s, WCHAR *out) {
    int quoted = *s == '"';
    if (quoted) ++s;
    DWORD n=0;
    while (*s && (quoted ? *s!='"' : (*s!=' ' && *s!='\t'))) {
        if (n>=32767 || *s=='"') return 0;
        if (out) out[n]=*s;
        ++n; ++s;
    }
    if (!n || (quoted && !*s)) return 0;
    if (out) out[n]=0;
    if (quoted) ++s;
    if (*s && *s!=' ' && *s!='\t') return 0;
    while (*s==' ' || *s=='\t') ++s;
    return s;
}

static DWORD supervise(WCHAR *line) {
    WCHAR *s=pathEnd(line,0);
    if (!s) return 120;
    DWORD pid=0;
    while (*s>='0' && *s<='9') {
        DWORD d=*s++-'0';
        if (pid>(0xffffffffu-d)/10) return 120;
        pid=pid*10+d;
    }
    if (pid<=1 || *s++!=' ' || !pathEnd(s,executable)) return 120;
    HANDLE wait[2];
    wait[0]=OpenProcess(0x00100000,0,pid); // SYNCHRONIZE only
    if (!wait[0]) return 121;
    HANDLE job=CreateJobObjectW(0,0);
    limits.flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!job || !SetInformationJobObject(job,9,&limits,sizeof limits) ||
        !AssignProcessToJobObject(job,GetCurrentProcess())) return 122;
    if (WaitForSingleObject(wait[0],0)!=258) return 123; // owner must still be alive
    startup.size=sizeof startup;
    startup.flags=0x100; // STARTF_USESTDHANDLES
    startup.input=GetStdHandle((DWORD)-10);
    startup.output=GetStdHandle((DWORD)-11);
    startup.error=GetStdHandle((DWORD)-12);
    HANDLE streams[] = {startup.input, startup.output, startup.error};
    for (int i=0;i<3;++i)
        if (streams[i] && streams[i]!=(HANDLE)-1 &&
            !SetHandleInformation(streams[i],1,1)) return 124;
    if (!CreateProcessW(executable,s,0,0,1,0x08000000,0,0,&startup,&child)) return 124;
    wait[1]=child.process;
    DWORD code;
    if (WaitForMultipleObjects(2,wait,0,0xffffffffu)!=1 ||
        !GetExitCodeProcess(child.process,&code)) return 125;
    return code;
}

#ifndef JOB_TEST
void start(void) { ExitProcess(supervise(GetCommandLineW())); }
#endif

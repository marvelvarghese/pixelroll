package transcode

import (
	"os/exec"
	"runtime"
	"syscall"

	"golang.org/x/sys/unix"
)

// start runs the program with limits on its memory and on the files it writes,
// after everything else on the machine, and ends it when the agent ends.
func start(cmd *exec.Cmd, memory, mayWrite int64) error {
	// The system ends the program when the thread that started it ends.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err := cmd.Start(); err != nil {
		return err
	}
	pid := cmd.Process.Pid
	for what, most := range map[int]uint64{unix.RLIMIT_DATA: uint64(memory), unix.RLIMIT_FSIZE: uint64(mayWrite), unix.RLIMIT_CORE: 0} {
		if err := unix.Prlimit(pid, what, &unix.Rlimit{Cur: most, Max: most}, nil); err != nil && err != unix.ESRCH {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return err
		}
	}
	_ = unix.Setpriority(unix.PRIO_PROCESS, pid, 15)
	return cmd.Wait()
}

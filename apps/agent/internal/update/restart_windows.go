package update

import (
	"os"
	"os/exec"
)

// Restart starts the program anew; this process then ends.
func Restart(program string) error {
	c := exec.Command(program, os.Args[1:]...)
	c.Stdout, c.Stderr = os.Stdout, os.Stderr
	if err := c.Start(); err != nil {
		return err
	}
	os.Exit(0)
	return nil
}

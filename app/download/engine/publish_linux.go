package engine

import "golang.org/x/sys/unix"

func publishNewDownload(partial, final string) error {
	return unix.Renameat2(unix.AT_FDCWD, partial, unix.AT_FDCWD, final, unix.RENAME_NOREPLACE)
}

package engine

import "golang.org/x/sys/windows"

func publishNewDownload(partial, final string) error {
	from, err := windows.UTF16PtrFromString(partial)
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(final)
	if err != nil {
		return err
	}
	return windows.MoveFile(from, to)
}

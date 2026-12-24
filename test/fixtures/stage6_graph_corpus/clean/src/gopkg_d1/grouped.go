package gopkg_d1

const (
	ExportedFirst = 1 +
		2
	ExportedSecond, localSecond = 3, 4
	ExportedRune                = 'a'
)

type (
	ExportedType struct {
		Field int
	}
	hiddenType int
)

var (
	ExportedMap = map[string]int{
		"ok": 1,
	}
	ExportedAfterMap = 9
)

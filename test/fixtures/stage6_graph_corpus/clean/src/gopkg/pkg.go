package gopkg

const ExportedConst = 99
const hiddenConst = 1

func PublicValue() int {
	return ExportedConst + hiddenConst
}

from gbm import *;from mkmodels import seam
json.dump([seam(fit(X[G%6!=f],Y[G%6!=f])) for f in range(6)],open('seam-folds.json','w'))
